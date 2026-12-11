# Redistribution review — 2026-12-08

Scope: macOS arm64 Ahrena Code candidate, not mobile, Windows, Linux or hosted marketing. Sources: upstream LICENSE and TRADEMARK.md, checked against https://github.com/pingdotgg/t3code/blob/main/LICENSE and https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md.

- MIT permits modification and redistribution, including commercial distribution, while retaining copyright and permission notices. Original LICENSE remains intact; the desktop package explicitly carries LICENSE-T3.txt and TRADEMARK-T3.md.
- README identifies the project as an unofficial fork and disclaims affiliation, endorsement and maintenance by T3 Tools. The packaged app also carries this attribution in Settings / Open source licenses, without an additional launch disclaimer at the user's request.
- macOS product name, bundle ID, app icon and primary in-app mark use Ahrena branding. Internal identifiers and compatibility references are not systematically renamed, to avoid breaking upstream protocols.
- The upstream trademark policy also covers visual trade dress. Preserving the T3 layout while changing colors/icons does not by itself prove that this requirement is satisfied. This review is not a blanket legal clearance.
- The original T3 application image remains in the GitHub source-control app authorization screens (AhrenaAppIcon). This is a reference to the upstream integration, not our product identity. Its use and the integration's availability to this independent fork need resolution before public redistribution; do not simply relabel an upstream OAuth app as Ahrena.
- The launch acknowledgement “We love T3 Code” remains at the user's request. The policy expressly describes factual plain-text attribution; this wording should be reviewed before public distribution.
- Third-party dependency licenses remain in the upstream license manifest and settings viewer. This pass does not independently audit every dependency's redistribution obligations.
- Windows, nightly and development artwork still have upstream asset paths. They are outside this macOS production candidate and must be reviewed before distributing those variants.

Decision: MIT source-code reuse is supported by the license. Do not claim all redistribution policies are satisfied or publish a public release based solely on this review. Keep the release candidate private while resolving the trademark/integration and cross-platform items above. Apple signature/notarization does not certify trademark or licensing compliance.
