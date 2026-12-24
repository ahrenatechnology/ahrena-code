import io
import subprocess
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import audit_squashfs as audit

NOW = datetime(2026, 12, 24, tzinfo=timezone.utc)
FEED = b"""<oval_definitions xmlns="http://oval.mitre.org/XMLSchema/oval-definitions-5"
 xmlns:l="http://oval.mitre.org/XMLSchema/oval-definitions-5#linux"
 xmlns:c="http://oval.mitre.org/XMLSchema/oval-common-5">
<generator><c:product_name>Canonical OVAL Generator</c:product_name>
<c:timestamp>2026-12-23T11:07:08</c:timestamp></generator>
<definitions><definition id="oval:com.ubuntu.noble:def:1" class="vulnerability">
<metadata><affected><platform>Ubuntu 24.04 LTS</platform></affected>
<reference source="CVE" ref_id="CVE-2026-150695"/></metadata>
<criteria><criterion test_ref="t1" comment="squashfs-tools source package in noble, might be affected and may need fixing."/></criteria>
</definition></definitions>
<tests><l:dpkginfo_test id="t1"><l:object object_ref="o1"/></l:dpkginfo_test></tests>
<objects><l:dpkginfo_object id="o1"><l:name var_ref="v1"/></l:dpkginfo_object></objects>
<states></states>
<variables><constant_variable id="v1"><value>squashfs-tools</value></constant_variable></variables>
</oval_definitions>"""
FIXED = FEED.replace(b'<l:object object_ref="o1"/>', b'<l:object object_ref="o1"/><l:state state_ref="s1"/>').replace(
    b'<states>', b'<states><l:dpkginfo_state id="s1"><l:evr operation="less than" datatype="debian_evr_string">1:4.6.1-1build2</l:evr></l:dpkginfo_state>'
).replace(b'might be affected and may need fixing.', b'is fixed')


class AuditTests(unittest.TestCase):
    def evaluate(self, data: bytes) -> None:
        with patch.object(audit, "MIN_DEFINITIONS", 1):
            audit.evaluate(io.BytesIO(data), "1:4.6.1-1build1", NOW)

    def test_unresolved_presence_rule_blocks_even_without_comment(self) -> None:
        with self.assertRaisesRegex(audit.Blocked, "CVE-2026-150695"):
            self.evaluate(FEED.replace(b"squashfs-tools source package", b"source package"))

    def test_fixed_requires_installed_version_at_least_fix(self) -> None:
        with patch.object(audit, "at_least", autospec=True, return_value=False) as compare:
            with self.assertRaisesRegex(audit.Blocked, "CVE-2026-150695"):
                self.evaluate(FIXED)
            compare.assert_called_once_with("1:4.6.1-1build1", "1:4.6.1-1build2")
            compare.return_value = True
            self.evaluate(FIXED)

    def test_incomplete_stale_or_wrong_release_blocks(self) -> None:
        for bad in (b"", FIXED[:-20], FIXED.replace(b"noble", b"jammy"),
                    FIXED.replace(b"2026-12", b"2025-12"), FIXED.replace(b'var_ref="v1"', b'var_ref="missing"'),
                    FIXED.replace(b'operation="less than"', b'operation="unknown"'),
                    FIXED.replace(b'state_ref="s1"', b'state_ref="missing"'),
                    FIXED.replace(b'<value>squashfs-tools</value>', b'')):
            with self.subTest(data=bad[-50:]), self.assertRaises(audit.Blocked):
                self.evaluate(bad)
        with self.assertRaises(audit.Blocked):
            audit.evaluate(io.BytesIO(FIXED), "1:4.6.1-1build1", NOW)

    def test_inconclusive_rule_cannot_be_overridden_by_version(self) -> None:
        with patch.object(audit, "at_least", autospec=True, return_value=True), self.assertRaises(audit.Blocked):
            self.evaluate(FIXED.replace(b"is fixed", b"might be affected and may need fixing."))

    def test_size_limit_applies_before_parsing(self) -> None:
        with patch.object(audit, "MAX_OVAL_BYTES", len(FIXED)):
            with patch.object(audit, "at_least", autospec=True, return_value=True):
                self.evaluate(FIXED)
            with patch.object(audit.ET, "parse", autospec=True) as parse:
                with self.assertRaises(audit.Blocked):
                    self.evaluate(FIXED + b" ")
                parse.assert_not_called()

    def test_matching_rule_does_not_hide_incomplete_vulnerability(self) -> None:
        for criteria in (b"", b"<criteria/>", b'<criteria><criterion test_ref="missing"/></criteria>',
                         b'<criteria><criterion test_ref="o1"/></criteria>',
                         b'<criterion test_ref="t1"/>'):
            other = (b'<definition id="oval:com.ubuntu.noble:def:2" class="vulnerability">'
                     + criteria + b'</definition>')
            with self.subTest(criteria=criteria), patch.object(audit, "at_least", autospec=True, return_value=True):
                with self.assertRaises(audit.Blocked):
                    self.evaluate(FIXED.replace(b"</definitions>", other + b"</definitions>"))

    def test_failure_log_has_only_code_id_and_validated_cve(self) -> None:
        for ref, suffix in ((b"CVE-2026-150695", " cve=CVE-2026-150695"), (b"invalid", "")):
            with self.assertRaises(audit.Blocked) as failure:
                self.evaluate(FEED.replace(b"CVE-2026-150695", ref))
            error = failure.exception
            error.args = ("private detail",)
            output = io.StringIO()
            with patch.object(audit.platform, "freedesktop_os_release", autospec=True, side_effect=error), patch("sys.stderr", output):
                self.assertEqual(audit.main(), 1)
            self.assertRegex(output.getvalue(), r"^::error::code=[A-Z_]+ id=[0-9a-f-]{36}" + suffix + r"\n$")

    def run_main(self, data: bytes) -> str:
        output = io.StringIO()
        release = {"ID": "ubuntu", "VERSION_ID": "24.04"}
        with (
            patch.object(audit.platform, "freedesktop_os_release", autospec=True, return_value=release),
            patch.object(audit, "BINARY", str(Path(sys.executable).resolve())),
            patch.object(audit.os, "environ", {"MEMORY_TARGET": "linux-x64"}),
            patch("sys.stdin", io.TextIOWrapper(io.BytesIO(data))),
            patch("sys.stderr", output),
        ):
            self.assertEqual(audit.main(), 1)
        return output.getvalue()

    def test_unknown_xml_encoding_is_sanitized(self) -> None:
        xml = b'<?xml version="1.0" encoding="private-unknown-encoding"?>' + FEED
        with patch.object(audit, "package_version", autospec=True, return_value="1:4.6.1-1build1"):
            output = self.run_main(xml)
        self.assertRegex(output, r"^::error::code=INVALID_OVAL id=[0-9a-f-]{36}\n$")

    def test_subprocess_failure_is_sanitized(self) -> None:
        failure = subprocess.CalledProcessError(1, "private command", stderr=b"private detail")
        with patch.object(audit, "query", autospec=True, side_effect=failure):
            output = self.run_main(FEED)
        self.assertRegex(output, r"^::error::code=VERIFICATION_FAILED id=[0-9a-f-]{36}\n$")

    def test_native_installed_package_only(self) -> None:
        for target, arch in (("linux-x64", "amd64"), ("linux-arm64", "arm64")):
            info = f"install ok installed squashfs-tools squashfs-tools {arch} 1:4.6.1-1build1"
            with patch.object(audit, "query", autospec=True, side_effect=[info, "squashfs-tools: /usr/bin/unsquashfs", "", ""]):
                self.assertEqual(audit.package_version(target), "1:4.6.1-1build1")
            for bad in ([info.replace(arch, "other")], [info, "other: /usr/bin/unsquashfs"],
                        [info, "squashfs-tools: /usr/bin/unsquashfs", "changed"]):
                with patch.object(audit, "query", autospec=True, side_effect=bad), self.assertRaises(audit.Blocked):
                    audit.package_version(target)


if __name__ == "__main__":
    unittest.main()
