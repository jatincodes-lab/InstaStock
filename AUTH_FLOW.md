# Sign-in flow plan

Status: sign-in, session restore, scoped workspace loading, sign-out, password recovery, and self-service signup are connected to the authentication API. Signup creates the first workspace without email verification. Product, stock, and location edits remain an in-memory preview. Authentication API behavior is specified in [AUTH_API_PLAN.md](AUTH_API_PLAN.md).

## Visual direction from the user's reference

- Use a bright, clean split-screen sign-in page: a broad left visual canvas (about 60–65% on desktop) and a quiet white form area on the right (about 35–40%, roughly 440 px maximum form width).
- Keep the reference's soft flowing bands, pale blue/cyan light, whitespace, and simple typography. Create an original abstract inventory-inspired visual; do not reuse Razorpay branding, logo, text, or exact artwork.
- Put the product mark at the upper left. The left-side message sits toward the lower left and explains a real product benefit (for example, “Your stock, in view.”). Do not invent customer counts, testimonials, trust claims, or payment-style promotional ribbons.
- Keep sign-in details on the right: small product mark, short welcome line, clear heading, one email field and one Continue button. After a valid email, reveal the password step in the same panel with Back and Sign in actions. This keeps the first step focused while retaining a minimal two-field login overall.
- Keep password recovery in the password step. Signup creates a tenant owner; invitations add other members. Omit social login until it is a confirmed product requirement.
- Suggested implementation for the moving canvas: lightweight CSS/SVG flowing bands or a small locally served decorative animation, with a static image/CSS still as fallback. Avoid a large third-party video or network request on initial load. If a video is later chosen, mute it, loop it, omit controls, provide a poster, pause it offscreen, and fall back to a static image.
- The visual is decorative: hide it from assistive technology and keep all sign-in text and actions outside the canvas. Respect `prefers-reduced-motion` by showing the still state; animation must never delay or block sign-in.
- On narrow screens, reduce or hide the visual area and let the form take priority. Keep it one-column, preserve contrast, and avoid cropping the form behind an overlay.

## Pages and sequence

1. **Sign-in form** - collect email and password, with password recovery available. The visual may reveal the password field after email entry, but must not call an account-existence endpoint.
2. **Sign in** - submit email and password together. Return the same generic failure for unknown email, wrong password, disabled user, or unusable membership. On success, open the only active tenant or let the user choose among authorized tenants.
3. **Create account** - enter email, password, and business name. Create the user and initial workspace with a `Main Branch` and `Main Warehouse` atomically, sign in immediately, and send no verification email.
4. **Password recovery request** - email only; always return the same safe response without exposing account status.
5. **Set a new password** - open a short-lived, single-use email link; enter and confirm a new password; invalidate prior sessions after a successful reset.
6. **Invite acceptance** - validate a short-lived one-time invite and accept membership. A new invited user sets a password; an existing user must sign in and cannot have their password changed by accepting an invite.

Public signup collects email, password, and business name. It creates a tenant owner and default `Main Branch` and `Main Warehouse` immediately without sending an email or verification link. Require same-origin CSRF protection, rate limits, server-side validation, and an atomic transaction. Do not expose a standalone account-existence lookup. Operator bootstrap remains a one-time recovery path, not normal signup.

## First-time workspace setup screen

After tenant signup creates the business, default branch, and warehouse—or an invited owner accepts an invitation—show any remaining authorized setup inside the signed-in product's light, rounded inset shell. Reuse the curved panel framing from the user's first reference: visible neutral outer margin, one large white rounded workspace panel, and the form fully inside it. Keep the bright split-screen canvas for sign-in; setup uses the light product shell and calm form styling.

1. **Business** — ask only for the business/workspace name (required). Offer currency and timezone as optional-on-screen settings with sensible defaults and the ability to change them later. Do not ask for tax, address, logo, staff, or subscription details at this point.
2. **First branch** — branch name required; code and address optional. Explain that branches group operating locations.
3. **First warehouse** — warehouse name required; location/address optional. Associate it with the branch just created. Explain that stock is held in warehouses.
4. **Ready** — confirm workspace, branch, and warehouse, then enter the dashboard. When the catalog is empty, offer product CSV import or adding a product, then guide users to enter opening stock. Do not invent sample stock or silently create products.

Keep this as one short guided setup with a visible step indicator, Back/Continue, and a clear “finish later” path where safe. Save each completed step so refresh/re-entry resumes safely; prevent duplicate business/branch/warehouse creation on retry. Do not expose data until membership and setup ownership are validated by the backend.

Existing users skip setup when their workspace is complete. A user with one authorized workspace enters it directly; a user with multiple workspaces chooses one first. An invited user without setup permission goes to their assigned workspace or a clear access state rather than tenant creation. Signup creates the initial owner membership; operator bootstrap is reserved for recovery.

Show field-level validation and preserve entries after recoverable network errors. Use skeletons only while loading saved setup state; never replace active form input with a skeleton. Mobile layout is one column with the same framed panel and reduced outer gutter.

## Sign-in behavior

- Required inputs are email and password. Trim email around the edges; preserve password bytes exactly and never trim it. Browser validation is helpful feedback; the server validates again.
- Use `autocomplete="username"` and `autocomplete="current-password"`; allow password managers and paste. Do not impose arbitrary character filtering on passwords.
- Show a concise pending state and prevent duplicate requests. On network/server failure, restore the action and preserve the email. Never clear or log the password unless the user leaves the form.
- Use a generic invalid-credentials message for unknown email, wrong password, disabled account, or unavailable membership. Never show tenant or membership details before authentication.
- Apply server-side rate limiting and audit failed/successful authentication without recording secrets. Use established secure password hashing; never store passwords in MongoDB or browser storage.
- Use secure, HTTP-only, same-site session cookies. Protect state-changing requests against CSRF as appropriate. Revoke sessions on password reset and membership removal.
- After authentication, resolve tenant memberships and location permissions on the server. Client-selected tenant/location is context, not authorization.
- Return users to a requested page only after validating its tenant and access scope.

## Error and loading states

- Initial page: framed shell renders immediately; no dashboard or tenant data appears before authentication.
- Submitting: button says “Signing in…”, is busy, and cannot be submitted twice.
- Invalid credentials: generic inline alert; email retained; password cleared after an auth rejection.
- Network/server error: explain that sign-in could not complete and offer retry; do not claim the credentials were checked if the request never reached the service.
- Password recovery: generic success confirmation; do not confirm account existence.
- Uninvited address: do not create an account; show safe invitation guidance without confirming whether the address is registered.
- Expired/used invite or reset link: explain next action and provide a safe way to restart.
- Authenticated user with no active tenant: show a useful access/contact state, never an empty inventory dashboard.

## Prototype boundary

The sign-in screen uses the server-backed email/password flow and never creates a tenant from an email address. After authentication, users can see their active memberships; the current workspace data screens are not yet connected to persisted business APIs, so the client must not present the setup or inventory prototype as saved data. Invitation acceptance still needs a browser flow. Keep the backend contract in [AUTH_API_PLAN.md](AUTH_API_PLAN.md) aligned with implementation.
