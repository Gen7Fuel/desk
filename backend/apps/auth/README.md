# Desk authentication

Desk accepts TheHub OpenID Connect sign-in for Desk users with an explicitly linked identity. The existing password login remains available during rollout. Both paths resolve access from the Desk user's role and permission overrides.

## Configure sign-in

Set these values in the Desk backend environment. Leave all four SSO settings unset to disable the new entry point.

| Setting | Value |
| --- | --- |
| `DESK_SSO_ISSUER` | TheHub HTTPS issuer URL ending in `/login-auth/sso`, without a trailing slash |
| `DESK_SSO_CLIENT_ID` | Desk's registered client ID |
| `DESK_SSO_CLIENT_SECRET` | Secret for the confidential Desk client, provisioned through the deployment's secret store |
| `DESK_SSO_REDIRECT_URI` | Desk's public HTTPS URL ending in `/api/auth/sso/callback`, registered exactly on TheHub |
| `JWT_SECRET` | Desk's own configured JWT signing secret |

Desk uses authorization code with S256 PKCE and verifies the RS256 ID token. The callback obtains the separate Hub API bearer from UserInfo. Desk stores the SSO attempt and one-time handoff in MongoDB. The browser holds short-lived Secure, HttpOnly cookies for the attempt and handoff. The login page redeems the handoff for the existing Desk bearer session.

An SSO session expires at the earlier of eight hours or the Hub API credential expiry. Desk signs a permission snapshot at sign-in. A role or identity-link change takes effect at the next sign-in or when the issued session expires. Desk logout clears the Desk browser session. TheHub sign-in can still be reused while the Hub browser session is active.

## Provision a pilot user

Run these operator commands from the backend runtime against the intended Desk MongoDB. Confirm the existing Desk account and TheHub user's immutable MongoDB ID through the respective administrative records. Use a named Hub user with approved Desk access.

```sh
node apps/auth/manage-auth.js link <desk-email> <hub-user-id>
node apps/auth/manage-auth.js unlink <desk-email> <hub-user-id>
```

Linking preserves the local role and permission overrides. An existing link to a different identity must be removed explicitly before assigning a replacement. The same Hub identity cannot be linked to multiple Desk accounts. A user without a Desk role starts with all permissions denied.

## Bootstrap an administrator

The HTTP bootstrap route has been removed. An operator with access to the Desk backend runtime can assign the initial admin through the following command.

```sh
node apps/auth/manage-auth.js bootstrap-admin <desk-email>
```

This creates the admin role with full permissions if needed, preserves existing role configuration and user overrides, and assigns the admin role to the account. Use the link command separately if that administrator should also sign in through SSO.

## Focused checks

```sh
npm test -- apps/auth/auth.routes.test.js apps/auth/auth.sso.test.js middleware/auth.test.js
```
