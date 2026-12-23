import getQAAuthorizationHeaders from '@libs/CloudflareAccess/getQAAuthorizationHeaders';

import getJWTAuthorizationHeader from './getJWTAuthorizationHeader';

/**
 * Decides the `Authorization` header of an API request and sends it with that header. A request to the QA server carries
 * the Cloudflare Access bearer, renewed first when it's about to expire, and every other request carries its JWT authToken.
 */
async function sendWithAuthorization<T>(url: string, authToken: unknown, send: (options: AuthorizedSendOptions) => Promise<T>): Promise<T> {
    const qaAuthorizationHeaders = await getQAAuthorizationHeaders(url);
    return send({
        authorizationHeaders: qaAuthorizationHeaders ?? getJWTAuthorizationHeader(url, authToken),
        shouldSkipPrefetch: !!qaAuthorizationHeaders,
    });
}

type AuthorizedSendOptions = {
    /** The Cloudflare Access bearer on the QA server, otherwise the JWT one */
    authorizationHeaders?: Record<string, string>;

    /** Set when the request carries the Cloudflare bearer, since a prefetch template would replay it at the next app start, long after it has expired */
    shouldSkipPrefetch: boolean;
};

export default sendWithAuthorization;
