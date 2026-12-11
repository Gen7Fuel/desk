# Desk authentication

TheHub OpenID Connect sign-in is the only way into Desk. There is no password login. Access needs a Desk user (Settings → Users) that has a role, and a Hub account whose role is not an in-store account. Desk resolves permissions from the Desk user's role and overrides.

## Configure sign-in

Set these values in the Desk backend environment. With all four SSO settings unset, nobody can sign in. This includes local development, which needs an HTTPS issuer.

| Setting | Value |
| --- | --- |
| `DESK_SSO_ISSUER` | TheHub HTTPS issuer URL ending in `/login-auth/sso`, without a trailing slash |
| `DESK_SSO_CLIENT_ID` | Desk's registered client ID |
| `DESK_SSO_CLIENT_SECRET` | Secret for the confidential Desk client, provisioned through the deployment's secret store |
| `DESK_SSO_REDIRECT_URI` | Desk's public HTTPS URL ending in `/api/auth/sso/callback`, registered exactly on TheHub |
| `JWT_SECRET` | Desk's own configured JWT signing secret |

Desk uses authorization code with S256 PKCE and verifies the RS256 ID token. The callback obtains the separate Hub API bearer from UserInfo. Desk stores the SSO attempt and one-time handoff in MongoDB. The browser holds short-lived Secure, HttpOnly cookies for the attempt and handoff. The login page redeems the handoff for the existing Desk bearer session.

An SSO session expires at the earlier of eight hours or the Hub API credential expiry. Desk signs a permission snapshot at sign-in. A role or identity-link change takes effect at the next sign-in or when the issued session expires. Desk logout clears the Desk browser session. TheHub sign-in can still be reused while the Hub browser session is active.

## Give someone access

Add them under Settings → Users with the email of their TheHub account, and give them a role. Their first sign-in links the two accounts by email. Later sign-ins match on the Hub account ID, so changing the email in Desk does not move the link.

TheHub lets anyone register an account with any email address, and refuses sign-in until a Hub administrator gives the account a role. Assigning that role is therefore the identity check that the email link relies on.

To move a Desk user to a different Hub account, remove the old link first. These commands run from the backend runtime with `DESK_SSO_ISSUER` set.

```sh
node apps/auth/manage-auth.js link <desk-email> <hub-user-id>
node apps/auth/manage-auth.js unlink <desk-email> <hub-user-id>
```

## Bootstrap an administrator

The HTTP bootstrap route has been removed. An operator with access to the Desk backend runtime can assign the initial admin through the following command.

```sh
node apps/auth/manage-auth.js bootstrap-admin <desk-email>
```

This creates the admin role with full permissions if needed, preserves existing role configuration and user overrides, and assigns the admin role to the account. That administrator then signs in through TheHub with the same email.

## Focused checks

```sh
npm test -- apps/auth/auth.routes.test.js apps/auth/auth.sso.test.js middleware/auth.test.js
```
