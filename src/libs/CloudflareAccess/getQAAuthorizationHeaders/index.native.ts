import type GetQAAuthorizationHeaders from './types';

// QA auth is web-only (see @libs/CloudflareAccess/Config/index.native.ts). This stub keeps HttpUtils, which every platform
// imports, from pulling the Cloudflare session module into the native bundles.
const getQAAuthorizationHeaders: GetQAAuthorizationHeaders = () => Promise.resolve(undefined);

export default getQAAuthorizationHeaders;
