# 4. Vanilla TypeScript web app

**Decision.** `web/` is a Vite project in plain TypeScript and CSS, with no UI framework.

**Why.** The interface is one page that renders a stream of events and a finished dictamen. The
surface is small, and the strict Content-Security-Policy (no inline scripts or styles) is simple to
keep when the code is ours. The
server serves the built `web/dist`, so there is a single deployable.

**Consequences.** The wire types in `web/src/types.ts` mirror `src/domain/dictamen.ts` and
`ProgressEvent` and are updated together. Strings shown to readers are Spanish from Spain.
