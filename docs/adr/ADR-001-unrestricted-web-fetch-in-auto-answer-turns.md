# ADR-001: Auto answer turns may fetch public URLs without a limit, and the owner accepts the risk

- **Status:** accepted
- **Date:** 2026-12-23
- **Issue:** #650

## Context

When Ahrena Auto answers a request itself, a guard in `apps/server/src/ahrena/autoOutcome.ts`
decides which tools that turn may call. When this record was written, the guard refused every public
web read, so Auto asked people to paste a page or to approve a delegation. #650 asks for those reads
to work. PR #675 implements that and was still open, waiting for this decision to be on record.

Allowing them opens a way for data to leave. The same turn can read local files. Where the session
has memory files, the Auto instructions (since #538) also tell it to read the person's memory before
it answers, so that content is normally in context when a page is fetched. The model picks the URL.
A page it reads can carry instructions that make it fetch another URL with private text in the
address, and full-access mode does not prompt before the fetch.

The instruction to treat retrieved text as data makes this less likely but enforces nothing. The
risk was found by reading the code. Nobody has reproduced it.

## Decision

PR #675 may land without a URL limit. With it, `WebFetch`, `WebSearch` and the foreground `web-fetch`
agent may reach any public URL in an Auto answer turn, and the guard does not check where a URL came
from or what it contains.

Fernando Seguim, the repository owner, decided this on 2026-12-23, when asked about the risk above.
The tech lead's session relayed his words, quoted here in full:

> A gente já expande pra todo entendi que essa preocupação é a segurança, a gente fecha essa issue é como é como ela tá e já abre uma nova implementando LM Guard aqui.

Translation, approximate because the original is informal: "We already expand to everyone. I
understood that this concern is security. We close this issue the way it is and already open a new
one implementing LM Guard here."

The tech lead read this as: the owner accepts the risk for #650 (PR #675) as documented, and the
mitigation is separate work. That reading is the tech lead's, not part of the quote.

## Consequences

This record changes no behavior. Once PR #675 lands, Auto can search the web and read public pages
without a delegation.

From then until a mitigation lands, a malicious page can try to take local file or memory content out
through a URL, and no code stops it. PR #675 does not mitigate this. Its refusal of background agents
and of every agent other than `web-fetch` addresses other risks.

The planned mitigation is #689: a deterministic check of where a URL came from, always on, plus an
optional LLM Guard layer. It is open and not in place. The change that lands it should supersede
this record.

## Alternatives considered

- **Limit URLs in the guard now**, to those from the person's message, a search result or a page
  already read. This would narrow the risk before the feature ships. It was left out of PR #675 and
  moved to #689, following the owner's decision to close #650 as it stands.
- **Keep refusing web reads until the mitigation exists.** This avoids the risk and leaves #650
  unfixed, which the owner's decision rules out.
