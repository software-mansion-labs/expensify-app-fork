/** The `Authorization` header a request to this URL carries to pass Cloudflare Access, or undefined when it carries none */
type GetQAAuthorizationHeaders = (url: string) => Promise<Record<string, string> | undefined>;

export default GetQAAuthorizationHeaders;
