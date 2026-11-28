# Feedback review workflow

The password-protected `/reviews` page supports feedback-linked proposals, exact-turn prefix replay packages, immutable candidate hashes, report import, per-case evidence, human decisions and revision history. The original dashboard and explorer link to it. D1 persists proposals across devices.

Evaluation execution is currently **external/manual**, not a background service. Request evaluation records a queued request only. An engineer downloads the candidate package, implements the change in an isolated runner and imports a completed report. No LLM calls, Yelp sends, GHL writes, prompt changes or agent deployments occur in this page. Never present drafted responses as actual replay outputs.

The exported package contains the original prefix, criteria, proposed change, candidate/prefix SHA-256, all 100 existing demo cases, and permanent tests from approved feedback. The report contract is included in the package. Run baseline and candidate on the same cases, replay the target reply, and add at least five nearby variations. Use isolated tool stubs; include actual output, errors and evidence, model/judge/version provenance and run times. Imported provenance is engineer-attested, not independently verified by this server.

Approval requires all required cases, matching candidate/prefix hashes, no errors or critical failures, all targeted/variant passes, and no previously passing regression case turning into a failure. Existing baseline failures remain visible. Approvals bind both candidate and report hashes. Local replay approval never becomes production-ready status. A report labeled production-matched-test should only be submitted after verifying prompt/model/tool/workflow parity in isolation.

Editing a proposal archives the previous contents, clears current results and decision, and requires rerun/reapproval. Approved criteria remain in the permanent regression fixture registry even when the original proposal is edited. Optimistic revision checks reject concurrent stale writes. Approval records a typed reviewer name plus authenticated shared account; it does not establish that the person is Serkan. Use separate reviewer accounts if authenticated attribution is needed later.

Deployment remains a separate operational action outside this application. An engineer must check current approved hashes and production-matched validation before publishing the bot. There is no automatic enforcement on changes made directly in Zapier.

Validation: `node --test tests/review-policy.test.mjs`; `npx tsc --noEmit`. `node tests/review-api.mjs` is a local-only preview integration test (port 4323, ignored `.sites-runtime/auth-test.json` credentials), with explicitly synthetic evidence. Never import its fixtures into production.
