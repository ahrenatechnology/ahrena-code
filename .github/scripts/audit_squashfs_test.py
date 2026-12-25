import io
import subprocess
import sys
import unittest
from datetime import datetime, timedelta, timezone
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
<tests><l:dpkginfo_test id="t1" check="at least one"><l:object object_ref="o1"/></l:dpkginfo_test></tests>
<objects><l:dpkginfo_object id="o1"><l:name var_ref="v1"/></l:dpkginfo_object></objects>
<states></states>
<variables><constant_variable id="v1"><value>squashfs-tools</value></constant_variable></variables>
</oval_definitions>"""
FIXED = FEED.replace(b'<l:object object_ref="o1"/>', b'<l:object object_ref="o1"/><l:state state_ref="s1"/>').replace(
    b'<states>', b'<states><l:dpkginfo_state id="s1"><l:evr operation="less than" datatype="debian_evr_string">1:4.6.1-1build2</l:evr></l:dpkginfo_state>'
).replace(b'might be affected and may need fixing.', b'is fixed')


class AuditTests(unittest.TestCase):
    def evaluate(self, data: bytes, accepted: dict[str, datetime] | None = None, now: datetime = NOW) -> None:
        with patch.object(audit, "MIN_DEFINITIONS", 1), patch.object(audit, "ACCEPTED_UNTRIAGED", accepted or {}):
            audit.evaluate(io.BytesIO(data), "1:4.6.1-1build1", now)

    def test_accepted_untriaged_cve_passes_only_before_its_expiry(self) -> None:
        until = NOW + timedelta(days=1)
        output = io.StringIO()
        with patch("sys.stderr", output):
            self.evaluate(FEED, {"CVE-2026-150695": until})
        self.assertEqual(output.getvalue(), "::warning::accepted untriaged cve=CVE-2026-150695 until=2026-12-25\n")
        for now in (until, until + timedelta(seconds=1)):
            with self.subTest(now=now), self.assertRaisesRegex(audit.Blocked, "CVE-2026-150695"):
                self.evaluate(FEED.replace(b"2026-12-23", b"2026-12-24"), {"CVE-2026-150695": until}, now)

    def test_acceptance_covers_only_the_named_untriaged_cve(self) -> None:
        accepted = {"CVE-2026-150695": NOW + timedelta(days=30)}
        with self.assertRaisesRegex(audit.Blocked, "CVE-2026-150696"):
            self.evaluate(FEED.replace(b"CVE-2026-150695", b"CVE-2026-150696"), accepted)
        with patch.object(audit, "at_least", autospec=True, return_value=False):
            for data in (FIXED, FIXED.replace(b"is fixed", b"might be affected and may need fixing.")):
                with self.subTest(data=data[-200:]), self.assertRaisesRegex(audit.Blocked, "CVE-2026-150695"):
                    self.evaluate(data, accepted)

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

    def test_each_package_test_requires_positive_check_and_existence(self) -> None:
        data = FIXED.replace(b"</criteria>", b'<criterion test_ref="t2"/></criteria>').replace(
            b"</tests>",
            b'<l:dpkginfo_test id="t2" ATTRS><l:object object_ref="o1"/>'
            b'<l:state state_ref="s1"/></l:dpkginfo_test></tests>',
        )
        positive = b'check="at least one"'
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            self.evaluate(data.replace(b"ATTRS", positive))
            self.evaluate(data.replace(b"ATTRS", positive + b' check_existence="at_least_one_exists"'))
            for attrs in (
                b'', b'check="none satisfy"', b'check="unknown"',
                positive + b' check_existence="none_exist"',
                positive + b' check_existence="unknown"',
            ):
                with self.subTest(attrs=attrs), self.assertRaises(audit.Blocked):
                    self.evaluate(data.replace(b"ATTRS", attrs))

    def test_unrelated_package_check_does_not_block_fixed_extractor(self) -> None:
        data = FIXED.replace(b"</criteria>", b'<criterion test_ref="t2"/></criteria>').replace(
            b"</tests>",
            b'<l:dpkginfo_test id="t2" check="none satisfy" check_existence="none_exist">'
            b'<l:object object_ref="o2"/></l:dpkginfo_test></tests>',
        ).replace(
            b"</objects>", b'<l:dpkginfo_object id="o2"><l:name>other</l:name></l:dpkginfo_object></objects>',
        )
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            self.evaluate(data)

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

    def test_unsupported_package_criteria_cannot_hide_behind_a_fixed_rule(self) -> None:
        leaf = b'<criterion test_ref="t1"/>'
        for extra in (
            b'<criterion negate="true" test_ref="t1"/>',
            b'<criteria negate="1"><criteria>' + leaf + b'</criteria></criteria>',
            b'<criteria operator="OR">' + leaf + b'</criteria>',
            b'<criteria operator="XOR">' + leaf + b'</criteria>',
            b'<criteria operator="ONE">' + leaf + b'</criteria>',
            b'<extend_definition definition_ref="oval:com.ubuntu.noble:def:2"/>',
            b'<unknown>' + leaf + b'</unknown>',
        ):
            data = FIXED.replace(b'</criteria>', extra + b'</criteria>').replace(
                b'</definitions>',
                b'<definition id="oval:com.ubuntu.noble:def:2" class="inventory"/></definitions>',
            )
            with self.subTest(extra=extra), patch.object(audit, "at_least", autospec=True, return_value=True):
                with self.assertRaises(audit.Blocked):
                    self.evaluate(data)

    def test_indirect_package_rule_in_mixed_definition_blocks(self) -> None:
        data = FIXED.replace(b'</tests>', b'<l:other_test id="t2"/></tests>')
        other = b"""<definition id="oval:com.ubuntu.noble:def:2" class="vulnerability">
          <criteria><criterion test_ref="t2"/>
          <extend_definition definition_ref="oval:com.ubuntu.noble:def:3"/></criteria>
          </definition><definition id="oval:com.ubuntu.noble:def:3" class="inventory">
          <criteria><criterion test_ref="t1"/></criteria></definition>"""
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            with self.assertRaises(audit.Blocked):
                self.evaluate(data.replace(b"</definitions>", other + b"</definitions>"))
            unrelated = other.replace(b'test_ref="t1"', b'test_ref="t2" negate="true"')
            self.evaluate(data.replace(b"</definitions>", unrelated + b"</definitions>"))

    def test_similar_package_through_two_extensions_is_unrelated(self) -> None:
        other = b"""<definition id="oval:com.ubuntu.noble:def:2" class="vulnerability">
          <criteria><criterion test_ref="t3"/>
          <extend_definition definition_ref="oval:com.ubuntu.noble:def:3"/></criteria></definition>
          <definition id="oval:com.ubuntu.noble:def:3" class="inventory">
          <criteria><extend_definition definition_ref="oval:com.ubuntu.noble:def:4"/></criteria></definition>
          <definition id="oval:com.ubuntu.noble:def:4" class="inventory">
          <criteria><criterion test_ref="t2" comment="squashfs-tools-ng source package"/></criteria>
          </definition>"""
        data = FIXED.replace(b"</definitions>", other + b"</definitions>").replace(
            b"</tests>", b'<l:other_test id="t3"/><l:dpkginfo_test id="t2"><l:object object_ref="o2"/></l:dpkginfo_test></tests>'
        ).replace(
            b"</objects>", b'<l:dpkginfo_object id="o2"><l:name>squashfs-tools-ng</l:name></l:dpkginfo_object></objects>'
        )
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            self.evaluate(data)
            with self.assertRaisesRegex(audit.Blocked, "INDIRECT_PACKAGE_RULE"):
                self.evaluate(data.replace(b">squashfs-tools-ng<", b">squashfs-tools<"))
            with self.assertRaisesRegex(audit.Blocked, "INDIRECT_PACKAGE_RULE"):
                self.evaluate(data.replace(b"squashfs-tools-ng source", b"squashfs-tools source"))

    def test_non_dpkg_comment_matches_only_the_full_debian_package_name(self) -> None:
        other = b"""<definition id="oval:com.ubuntu.noble:def:2" class="vulnerability">
          <criteria><criterion test_ref="t2" comment="check 'NAME:amd64'"/></criteria></definition>"""
        data = FIXED.replace(b"</definitions>", other + b"</definitions>").replace(
            b"</tests>", b'<l:other_test id="t2"/></tests>'
        )
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            for name in (b"squashfs-tools-ng", b"squashfs-tools+dbg", b"lib.squashfs-tools", b"squashfs-tools2"):
                with self.subTest(name=name):
                    self.evaluate(data.replace(b"NAME", name))
            with self.assertRaisesRegex(audit.Blocked, "UNSUPPORTED_TEST"):
                self.evaluate(data.replace(b"NAME", b"squashfs-tools"))

    def test_referencing_a_checked_package_definition_is_not_a_direct_check(self) -> None:
        data = FIXED.replace(b'</tests>', b'<l:other_test id="t2"/></tests>')
        other = b"""<definition id="oval:com.ubuntu.noble:def:2" class="vulnerability">
          <criteria><criterion test_ref="t2"/>
          <extend_definition definition_ref="oval:com.ubuntu.noble:def:1"/></criteria>
          </definition>"""
        with patch.object(audit, "at_least", autospec=True, return_value=True), self.assertRaises(audit.Blocked):
            self.evaluate(data.replace(b"</definitions>", other + b"</definitions>"))

    def test_native_applicability_and_positive_nested_conjunction(self) -> None:
        applicability = (b'<extend_definition applicability_check="true" '
                         b'definition_ref="oval:com.ubuntu.noble:def:100"/>')
        data = FIXED.replace(b'<criteria>', b'<criteria>' + applicability + b'<criteria operator="AND" negate="false">')
        data = data.replace(b'</criteria>', b'</criteria></criteria>')
        with patch.object(audit, "at_least", autospec=True, return_value=True), self.assertRaises(audit.Blocked):
            self.evaluate(data)
        data = data.replace(
            b'</definitions>',
            b'<definition id="oval:com.ubuntu.noble:def:100" class="inventory"/></definitions>',
        )
        with patch.object(audit, "at_least", autospec=True, return_value=True):
            self.evaluate(data)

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
