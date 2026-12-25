"""Check the native extractor against Canonical's Noble vulnerability definitions."""

import io
import os
import platform
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import BinaryIO
from uuid import uuid4

BINARY = "/usr/bin/unsquashfs"
PACKAGE = "squashfs-tools"
PACKAGE_NAME = re.compile(rf"(?<![a-z0-9+.-]){re.escape(PACKAGE)}(?![a-z0-9+.-])")
OVAL = "{http://oval.mitre.org/XMLSchema/oval-definitions-5}"
LINUX = "{http://oval.mitre.org/XMLSchema/oval-definitions-5#linux}"
COMMON = "{http://oval.mitre.org/XMLSchema/oval-common-5}"
# Noble had 42,790 definitions on 2026-12-23. Reject partial exports.
MIN_DEFINITIONS = 40000
MAX_OVAL_BYTES = 512 * 1024 * 1024
# Untriaged CVEs accepted until the given instant. An entry covers only Canonical's
# "might be affected" state: once a fixed version is published, the installed one must reach it.
ACCEPTED_UNTRIAGED = {
    # unsquashfs null-pointer dereference following symlinks (CVSS 3.3, local, availability
    # only). The runner unpacks only the AppImage this workflow built, on an ephemeral VM.
    "CVE-2026-150695": datetime(2027, 1, 24, tzinfo=timezone.utc),
}


class Blocked(Exception):
    def __init__(self, code: str, cve: str | None = None) -> None:
        self.code = code
        self.cve = cve
        super().__init__(code, cve)


def read_oval(stream: BinaryIO) -> ET.Element:
    with io.BytesIO() as data:
        while chunk := stream.read(min(1024 * 1024, MAX_OVAL_BYTES - data.tell() + 1)):
            if data.tell() + len(chunk) > MAX_OVAL_BYTES:
                raise Blocked("OVAL_TOO_LARGE")
            data.write(chunk)
        data.seek(0)
        try:
            return ET.parse(data).getroot()
        except LookupError as error:
            raise Blocked("INVALID_OVAL") from error


def query(*args: str) -> str:
    return subprocess.check_output(args, text=True, stderr=subprocess.PIPE, timeout=30).strip()


def package_version(target: str) -> str:
    arch = {"linux-arm64": "arm64", "linux-x64": "amd64"}[target]
    fields = query(
        "/usr/bin/dpkg-query", "-W",
        "-f=${Status} ${Package} ${source:Package} ${Architecture} ${Version}", PACKAGE,
    ).split()
    if fields[:-1] != ["install", "ok", "installed", PACKAGE, PACKAGE, arch]:
        raise Blocked("INVALID_PACKAGE")
    if query("/usr/bin/dpkg-query", "-S", BINARY) != f"{PACKAGE}: {BINARY}":
        raise Blocked("INVALID_OWNER")
    if query("/usr/bin/dpkg", "--verify", PACKAGE):
        raise Blocked("PACKAGE_CHANGED")
    query("/usr/bin/dpkg", "--validate-version", fields[-1])
    return fields[-1]


def at_least(installed: str, fixed: str) -> bool:
    query("/usr/bin/dpkg", "--validate-version", fixed)
    return subprocess.run(
        ["/usr/bin/dpkg", "--compare-versions", installed, "ge", fixed],
        stderr=subprocess.PIPE, timeout=10, check=False,
    ).returncode == 0


def evaluate(stream: BinaryIO, installed: str, now: datetime) -> None:
    try:
        root = read_oval(stream)
        if root.tag != OVAL + "oval_definitions":
            raise Blocked("INVALID_OVAL")
        generator = root.find(OVAL + "generator")
        if generator is None or generator.findtext(COMMON + "product_name") != "Canonical OVAL Generator":
            raise Blocked("INVALID_GENERATOR")
        timestamp = datetime.fromisoformat(root.findtext(f"{OVAL}generator/{COMMON}timestamp") or "")
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
        if not timedelta() <= now - timestamp <= timedelta(days=7):
            raise Blocked("INVALID_TIMESTAMP")
        check_definitions(root, installed, now)
    except (ET.ParseError, ValueError, KeyError) as error:
        raise Blocked("INVALID_OVAL") from error


def index_sections(root: ET.Element) -> dict[str, ET.Element]:
    nodes: dict[str, ET.Element] = {}
    for section in ("tests", "objects", "states", "variables"):
        group = root.find(OVAL + section)
        if group is None:
            raise Blocked("MISSING_SECTION")
        for node in group:
            key = node.attrib["id"]
            if key in nodes:
                raise Blocked("DUPLICATE_NODE")
            nodes[key] = node
    return nodes


def check_definitions(root: ET.Element, installed: str, now: datetime) -> None:
    nodes = index_sections(root)
    definitions = root.findall(f"{OVAL}definitions/{OVAL}definition")
    ids = {item.attrib["id"] for item in definitions}
    if len(definitions) < MIN_DEFINITIONS or len(ids) != len(definitions):
        raise Blocked("INCOMPLETE_DEFINITIONS")
    # Every indirect path into a package rule ends in a reference to its definition.
    referenced: set[str] = set()
    for definition in definitions:
        links = definition.iter(OVAL + "extend_definition")
        referenced.update(link.attrib["definition_ref"] for link in links)
    if not referenced.issubset(ids):
        raise Blocked("MISSING_DEFINITION")
    matched = False
    for definition in definitions:
        if not definition.attrib["id"].startswith("oval:com.ubuntu.noble:def:"):
            raise Blocked("WRONG_RELEASE")
        if definition.attrib["id"] in referenced:
            reject_package_reference(definition, nodes)
        if definition.get("class") != "vulnerability":
            continue
        if check_vulnerability(definition, nodes, installed, now):
            matched = True
    if not matched:
        raise Blocked("NO_PACKAGE_RULE")


def reject_package_reference(definition: ET.Element, nodes: dict[str, ET.Element]) -> None:
    for criterion in definition.iter(OVAL + "criterion"):
        test = nodes[criterion.attrib["test_ref"]]
        if PACKAGE_NAME.search(criterion.get("comment", "")) or (
            test.tag == LINUX + "dpkginfo_test" and matches_package(test, nodes)
        ):
            raise Blocked("INDIRECT_PACKAGE_RULE")


def validate_package_criteria(criteria: ET.Element) -> None:
    for node in criteria.iter():
        if node.get("negate", "false") not in ("false", "0"):
            raise Blocked("NEGATED_PACKAGE_RULE")
        if node.get("operator", "AND") != "AND":
            raise Blocked("UNSUPPORTED_OPERATOR")
        if node.tag == OVAL + "criteria" and len(node):
            continue
        if node.tag == OVAL + "criterion" and not len(node):
            continue
        # The runner's Ubuntu release is verified independently in main.
        if (
            node.tag == OVAL + "extend_definition"
            and node.get("applicability_check") == "true"
            and node.get("definition_ref") == "oval:com.ubuntu.noble:def:100"
            and not len(node)
        ):
            continue
        raise Blocked("UNSUPPORTED_PACKAGE_CRITERIA")


def check_vulnerability(
    definition: ET.Element, nodes: dict[str, ET.Element], installed: str, now: datetime
) -> bool:
    matched = False
    (criteria,) = definition.findall(OVAL + "criteria")
    rules = criteria.findall(".//" + OVAL + "criterion")
    if not rules:
        raise Blocked("MISSING_CRITERIA")
    for criterion in rules:
        test = nodes[criterion.attrib["test_ref"]]
        if not test.tag.endswith("_test"):
            raise Blocked("INVALID_TEST_REFERENCE")
        if test.tag != LINUX + "dpkginfo_test":
            if PACKAGE_NAME.search(criterion.get("comment", "")):
                raise Blocked("UNSUPPORTED_TEST")
            continue
        if not matches_package(test, nodes):
            if PACKAGE_NAME.search(criterion.get("comment", "")):
                raise Blocked("PACKAGE_MISMATCH")
            continue
        if not matched:
            validate_package_criteria(criteria)
            matched = True
        if definition.findtext(f"{OVAL}metadata/{OVAL}affected/{OVAL}platform") != "Ubuntu 24.04 LTS":
            raise Blocked("WRONG_PLATFORM")
        cve = definition.find(f"{OVAL}metadata/{OVAL}reference[@source='CVE']")
        if cve is None or not re.fullmatch(r"CVE-\d{4}-\d{4,}", cve.attrib["ref_id"]):
            raise Blocked("INVALID_CVE")
        uncertain = "might be affected" in criterion.get("comment", "").lower()
        if uncertain and not test.findall(LINUX + "state") and accepted(cve.attrib["ref_id"], now):
            continue
        if uncertain or not fixed_for(test, nodes, installed):
            raise Blocked("UNRESOLVED_OR_AFFECTED", cve.attrib["ref_id"])
    return matched


def accepted(cve: str, now: datetime) -> bool:
    until = ACCEPTED_UNTRIAGED.get(cve)
    if until is None or now >= until:
        return False
    print(f"::warning::accepted untriaged cve={cve} until={until.date().isoformat()}", file=sys.stderr)
    return True


def matches_package(test: ET.Element, nodes: dict[str, ET.Element]) -> bool:
    obj, = test.findall(LINUX + "object")
    package = nodes[obj.attrib["object_ref"]]
    if package.tag != LINUX + "dpkginfo_object":
        raise Blocked("INVALID_OBJECT")
    name, = package.findall(LINUX + "name")
    if "var_ref" not in name.attrib:
        if not name.text:
            raise Blocked("MISSING_NAME")
        return name.text == PACKAGE
    variable = nodes[name.attrib["var_ref"]]
    if variable.tag != OVAL + "constant_variable":
        raise Blocked("INVALID_VARIABLE")
    values = [item.text for item in variable.findall(OVAL + "value")]
    if not values or not all(values):
        raise Blocked("EMPTY_VARIABLE")
    return PACKAGE in values


def fixed_for(test: ET.Element, nodes: dict[str, ET.Element], installed: str) -> bool:
    if test.get("check") != "at least one":
        return False
    if test.get("check_existence", "at_least_one_exists") != "at_least_one_exists":
        return False
    states = test.findall(LINUX + "state")
    if not states:
        return False
    state, = states
    rule = nodes[state.attrib["state_ref"]]
    if rule.tag != LINUX + "dpkginfo_state":
        raise Blocked("INVALID_STATE")
    evr, = rule
    if (evr.tag != LINUX + "evr" or evr.get("operation") != "less than"
            or evr.get("datatype") != "debian_evr_string" or not evr.text):
        raise Blocked("UNSUPPORTED_VERSION_RULE")
    return at_least(installed, evr.text)


def main() -> int:
    try:
        release = platform.freedesktop_os_release()
        if release["ID"] != "ubuntu" or release["VERSION_ID"] != "24.04":
            raise Blocked("WRONG_OS")
        binary = Path(BINARY)
        if binary.resolve(strict=True) != binary or not binary.is_file() or not os.access(binary, os.X_OK):
            raise Blocked("INVALID_EXECUTABLE")
        version = package_version(os.environ["MEMORY_TARGET"])
        evaluate(sys.stdin.buffer, version, datetime.now(timezone.utc))
    except Blocked as error:
        reference = f" cve={error.cve}" if error.cve else ""
        print(f"::error::code={error.code} id={uuid4()}{reference}", file=sys.stderr)
        return 1
    except (OSError, KeyError, subprocess.SubprocessError):
        print(f"::error::code=VERIFICATION_FAILED id={uuid4()}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
