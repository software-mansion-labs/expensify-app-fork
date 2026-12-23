import {isQAServerRequest} from '@libs/CloudflareAccess/Config';

import {getAccessTokenAfterRefresh, isSessionNearExpiry, refreshCloudflareSession} from '@userActions/CloudflareSession';
import {readCloudflareSession} from '@userActions/CloudflareSessionStorage';

import CONST from '@src/CONST';

import type GetQAAuthorizationHeaders from './types';

/**
 * Builds the Cloudflare Access bearer header for a request to the QA server, and renews the session first when its
 * access token is about to expire, so the request isn't sent with a token Access would refuse.
 */
const getQAAuthorizationHeaders: GetQAAuthorizationHeaders = async (url) => {
    const session = isQAServerRequest(url) ? readCloudflareSession() : null;
    if (!session) {
        return undefined;
    }

    // The refresh token stays valid until the grant ends, so a token that expired while the app was offline is renewed here too
    const accessToken = isSessionNearExpiry(session) ? getAccessTokenAfterRefresh(await refreshCloudflareSession(session.accessToken)) : session.accessToken;

    return accessToken ? {[CONST.HTTP_HEADER_NAMES.AUTHORIZATION]: `Bearer ${accessToken}`} : undefined;
};

export default getQAAuthorizationHeaders;
