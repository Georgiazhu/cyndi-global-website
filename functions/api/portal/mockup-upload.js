// POST /api/portal/mockup-upload: retired. Clients no longer upload their own design into the old JSON flow.
// Reference material goes through POST /api/client/projects/:no/assets (asset.upload); designs come from Cyndi in the Mockups tab.
// The route answers 410 to everyone (any method) and reads and writes nothing: no session lookup, no storage, no database.
import { json } from '../../_lib/auth.js';

const GONE = { error: 'This upload route is retired; use the Mockups tab and the project assets route', code: 'USE_MOCKUPS_TAB' };
const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie' };

export async function onRequest() {
  return json(GONE, 410, headers);
}
