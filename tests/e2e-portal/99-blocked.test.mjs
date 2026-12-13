// Cases of the HTTP type that cannot run in this local setup. Each is recorded as blocked with the reason.
import { tc } from './helpers.mjs';

const why = {
  'REQ-49': 'needs a server without a mail setting; the local server runs with the local log mail mode as instructed, so the "mail is not configured" branch cannot be reached without restarting it with different settings',
  'ERR-12': 'same as REQ-49 (needs a server without a mail setting)',
  'EML-02': 'needs a mail provider that fails; log mode always succeeds, so a failing send (outbox row failed, business action still succeeds) cannot be produced over HTTP here',
  'RDM-13b': 'the always-fail Turnstile test secret would need a second server configuration; only the always-pass test keys are configured. A missing token (CAPTCHA_REQUIRED) was covered in RDM-13/14/16',
  'AUTH-25b': 'the 503 without a caller address is only reachable from a non-loopback host; the local server treats loopback as address "local"',
  'REQ-16b': 'the 300-line order was run on local SQLite (REQ-16); the plan asks for one run on real D1, which needs a staging environment',
  'STK-12': 'a failure in the middle of the create batch cannot be forced over HTTP; only the in-memory unit tests can inject one',
  'AUTH-17b': 'the 15-minute life of the verify token itself cannot be waited out; only the code expiry was exercised by backdating the row',
  'RDM-30': 'real Turnstile widget needs a browser (manual case)',
};
for (const [id, reason] of Object.entries(why)) tc(id, 'cannot run in this environment', async (c) => { c.blocked(reason); });
