import {isAuthenticationChallenge, parseHttpResponse} from '@libs/MultifactorAuthentication/shared/helpers';
import VALUES from '@libs/MultifactorAuthentication/VALUES';

describe('MultifactorAuthentication shared helpers', () => {
    describe('isAuthenticationChallenge', () => {
        it('should require allowCredentials to be an array', () => {
            expect(isAuthenticationChallenge({rpId: 'expensify.com', allowCredentials: []})).toBe(true);
            expect(isAuthenticationChallenge({rpId: 'expensify.com', allowCredentials: null})).toBe(false);
            expect(isAuthenticationChallenge({rpId: 'expensify.com', allowCredentials: undefined})).toBe(false);
            expect(isAuthenticationChallenge({rpId: 'expensify.com', allowCredentials: 'invalid'})).toBe(false);
        });
    });

    describe('parseHttpResponse', () => {
        it('should return undefined reason for a 200 response when the map has no SUCCESS entry', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(200, responseMap, 'OK');

            expect(result.httpStatusCode).toBe(200);
            expect(result.reason).toBeUndefined();
        });

        it('should match a 4xx message and return the corresponding reason', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(401, responseMap, 'Registration required');

            expect(result.httpStatusCode).toBe(401);
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
        });

        it.each(Object.entries(VALUES.API_RESPONSE_MAP))('maps a refused signed challenge for %s', (_, responseMap) => {
            // Given a command whose own map doesn't know the message
            // When the server refuses the signed challenge
            const result = parseHttpResponse(401, responseMap, '401 Authentication required');

            // Then the shared mapping names it, so the machine can tell it from any other client error
            expect(result.httpStatusCode).toBe(401);
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.AUTHENTICATION_REQUIRED);
        });

        it('maps a refused signed challenge whatever the case of the message', () => {
            // Given the backend may change the message's casing
            // When the server refuses the signed challenge
            const result = parseHttpResponse(401, VALUES.API_RESPONSE_MAP.APPROVE_TRANSACTION, 'authentication REQUIRED');

            // Then it is matched like the messages in the command maps
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.AUTHENTICATION_REQUIRED);
        });

        it("lets the command's own map win over the shared mapping", () => {
            // Given a message both the command's map and the shared mapping could match
            // When a command that maps it itself gets a client error with it
            const result = parseHttpResponse(400, VALUES.API_RESPONSE_MAP.APPROVE_TRANSACTION, '400 Transaction already approved');

            // Then the command's reason is kept, because the shared mapping is only a fallback
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.ALREADY_APPROVED_APPROVE_ATTEMPTED);
        });

        it('keeps the generic client error for another 4xx message', () => {
            // Given a message that only starts like the refused challenge one
            // When a client error carries it
            const result = parseHttpResponse(401, VALUES.API_RESPONSE_MAP.APPROVE_TRANSACTION, 'Authentication required for something else');

            // Then it stays unrecognized, because only the exact answer says the challenge was refused
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.UNRECOGNIZED);
        });

        it('keeps a server error a server error even with the same message', () => {
            // Given a 5xx, which says nothing about the challenge
            // When it carries the refused challenge message
            const result = parseHttpResponse(500, VALUES.API_RESPONSE_MAP.APPROVE_TRANSACTION, 'Authentication required');

            // Then it is still reported as a server error
            expect(result.reason).toBe(VALUES.REASON.SERVER_ERRORS.UNRECOGNIZED);
        });

        it('should return LOCAL_ERROR for an unmapped HTTP code', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(999, responseMap, 'Something is needed');

            expect(result.httpStatusCode).toBe(999);
            expect(result.reason).toBe(VALUES.REASON.LOCAL_ERRORS.UNHANDLED_API_RESPONSE);
        });

        it('should return LOCAL_ERROR for an undefined HTTP code', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(undefined, responseMap, undefined);

            expect(result.httpStatusCode).toBe(0);
            expect(result.reason).toBe(VALUES.REASON.LOCAL_ERRORS.UNHANDLED_API_RESPONSE);
        });

        it('should return the same reason for the same message regardless of 4xx status code', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result401 = parseHttpResponse(401, responseMap, 'Registration required');
            const result418 = parseHttpResponse(418, responseMap, 'Registration required');

            expect(result401.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
            expect(result418.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
        });

        it('should match backend messages case-insensitively', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const resultUpper = parseHttpResponse(401, responseMap, 'REGISTRATION REQUIRED');
            const resultMixed = parseHttpResponse(401, responseMap, 'Registration REQUIRED');

            expect(resultUpper.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
            expect(resultMixed.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
        });

        it('should fall back to CLIENT_ERROR for a 4xx response with no matching message', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(403, responseMap, 'Some unrecognized error');

            expect(result.httpStatusCode).toBe(403);
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.UNRECOGNIZED);
        });

        it('should fall back to SERVER_ERROR for a 5xx response with no matching message', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(503, responseMap, 'Service unavailable');

            expect(result.httpStatusCode).toBe(503);
            expect(result.reason).toBe(VALUES.REASON.SERVER_ERRORS.UNRECOGNIZED);
        });

        it('should return the string reason directly when SUCCESS maps to a string (DENY_TRANSACTION)', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.DENY_TRANSACTION;
            const result = parseHttpResponse(200, responseMap, undefined);

            expect(result.httpStatusCode).toBe(200);
            expect(result.reason).toBe(VALUES.REASON.FLOW_OUTCOMES.TRANSACTION_DENIED);
        });

        it('should fall back to CLIENT_ERROR for a 4xx response when the source map is empty', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.CHANGE_CARD_PIN;
            const result = parseHttpResponse(400, responseMap, 'Some error');

            expect(result.httpStatusCode).toBe(400);
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.UNRECOGNIZED);
        });

        it('should match backend message via endsWith when response has a prefix', () => {
            const responseMap = VALUES.API_RESPONSE_MAP.REQUEST_AUTHENTICATION_CHALLENGE;
            const result = parseHttpResponse(401, responseMap, 'Error: Registration required');

            expect(result.httpStatusCode).toBe(401);
            expect(result.reason).toBe(VALUES.REASON.CLIENT_ERRORS.REGISTRATION_REQUIRED);
        });
    });
});
