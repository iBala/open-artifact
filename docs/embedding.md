# Embedding Open Artifact in your product

This guide is for teams putting Open Artifact dashboards and docs inside their own app (a "host"). It covers:

1. Serving Open Artifact under a path of your own domain (`OA_BASE_PATH`).
2. Choosing between same-origin cookie mode and cross-origin frame mode.
3. Registering your host and its origins.
4. Embedding with `embed.js`, and the `postMessage` protocol underneath it.

## 1. Serving under a base path

Set `OA_BASE_PATH` to the path you proxy Open Artifact under. Keep `BASE_URL` as the origin alone:

```sh
BASE_URL=https://erp.example.com
OA_BASE_PATH=/artifacts
```

Every route then lives under `/artifacts`: the web app and its assets, the API, `/artifacts/mcp`, OAuth and its `/.well-known` metadata, the live-editing websocket at `/artifacts/realtime`, `/artifacts/a/:slug`, `/artifacts/embed/:id` and `/artifacts/embed.js`. Links in emails and API responses are built from `BASE_URL` plus the base path. Session cookies are scoped to the base path; set `OA_COOKIE_PATH` only to scope them differently.

The same container image works at any base path. You don't rebuild anything. With `OA_BASE_PATH` empty, Open Artifact serves from the root, as it always has.

Outside the base path the server answers only three things: `/healthz` (for the container health check), a redirect from `/` to the base path, and the OAuth discovery documents that MCP clients look up at the origin root (see below).

### nginx

```nginx
location /artifacts/ {
    proxy_pass http://open-artifact:3000;   # no trailing slash: keep the path
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    # The live-editing websocket.
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 1h;
    client_max_body_size 30m;
}

# Only if MCP clients (Claude, ChatGPT) connect to /artifacts/mcp: the OAuth
# discovery documents they look for at the root, with the path inserted.
location /.well-known/oauth-authorization-server/artifacts { proxy_pass http://open-artifact:3000; }
location /.well-known/oauth-protected-resource/artifacts/ { proxy_pass http://open-artifact:3000; }
```

with, at the `http` level:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }
```

Forward the path unchanged. Don't strip `/artifacts` (in nginx terms: no URI part after the upstream address in `proxy_pass`).

### Caddy

```caddy
erp.example.com {
    handle /artifacts* {
        reverse_proxy open-artifact:3000
    }
    # Only for MCP clients, as above.
    handle /.well-known/oauth-authorization-server/artifacts {
        reverse_proxy open-artifact:3000
    }
    handle /.well-known/oauth-protected-resource/artifacts/* {
        reverse_proxy open-artifact:3000
    }
    # ...the rest of your app
}
```

Caddy proxies websockets on its own. Use `handle`, not `handle_path`, because `handle_path` strips the prefix.

## 2. Same origin or cross-origin

| | Same origin (recommended) | Cross-origin frame |
|---|---|---|
| Where Open Artifact lives | Under your domain, at `OA_BASE_PATH` | Its own domain, e.g. `oa.example.com` |
| Session | First-party `oa_session` cookie, `HttpOnly`, scoped to the base path | A session token held in the frame's memory |
| Sign-in | Your backend's launch token, exchanged once: the browser posts it to `{base}/auth/host/launch`, as a form post with `launch_token` (which redirects to the token's `return_to`) or as JSON. The response sets the cookie. | The frame exchanges the launch token itself, after the handshake below |
| Survives third-party cookie blocking | Yes | Yes (no cookies are used) |

Both modes use the same embed view and the same messages. In same-origin mode the frame is already signed in by the cookie, so `oa:ready` says `signedIn: true` and `embed.js` doesn't ask you for a launch token.

### Launch tokens

Your backend signs a launch token for the person who is signed in to your app: a JWT, ES256 or EdDSA, signed with the key you registered. It's valid for at most 60 seconds and can be used once.

| Claim | Value |
|---|---|
| `iss` | Your `hostId` |
| `aud` | `BASE_URL` plus the base path, e.g. `https://erp.example.com/artifacts` (or that plus `/auth/host/launch`) |
| `sub` | Your user id. People are identified by `(hostId, sub)`, never by email. |
| `wid` | The workspace to open |
| `email`, `name`, `roles` | Your roles map to workspace roles through the role map you registered |
| `iat`, `exp`, `jti` | `exp` at most 60 s after `iat`; a fresh `jti` every time |
| `return_to` (optional) | Same-origin mode only. A path inside the app (`/a/<slug>`, base path added for you) or a full URL on this instance. |

Never send a launch token to a browser that isn't the person it names, and never put one in a URL.

## 3. Registering your host

An instance admin registers the host with `POST {base}/api/admin/hosts`:

```json
{
  "hostId": "acme",
  "name": "Acme ERP",
  "jwksUrl": "https://erp.example.com/.well-known/jwks.json",
  "allowedWorkspaces": ["<workspace id>"],
  "allowedOrigins": ["https://erp.example.com"],
  "scopes": ["dashboards:read", "docs:read", "comments:read"],
  "roleMap": { "analyst": "member", "owner": "admin" }
}
```

`allowedOrigins` does two jobs:

- **Framing.** `{base}/embed/:id?host=acme` is served with `Content-Security-Policy: frame-ancestors 'self' <your origins>`. A page on any other origin can't frame it. Without `?host=`, or with a host that's unknown or disabled, only Open Artifact's own pages can frame it. Every other page, including the rest of the app, is served with `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, so it can't be framed from your origin; use the embed view.
- **Messages.** The frame posts only to these origins and accepts commands only from them.

Each entry is an origin: scheme, host and port, with no path and no trailing slash. Disabling the host stops both at once.

Your registered origins may also call `{base}/api/*` and `{base}/auth/host/launch` cross-origin with a bearer token (CORS). Credentials are never allowed, so a cookie can't ride along. Other origins get no CORS headers.

## 4. Embedding

### With embed.js

`embed.js` is a static file with no build step:

```html
<div id="report"></div>
<script src="https://oa.example.com/artifacts/embed.js"></script>
<script>
  const embed = OpenArtifact.embed({
    container: document.getElementById('report'),   // an element or a selector
    url: 'https://oa.example.com/artifacts/embed/<dashboard id>?host=acme&chrome=none',
    // Cross-origin frame mode: your backend mints a launch token for the signed-in person.
    getLaunchToken: () => fetch('/oa/launch-token', { credentials: 'include' }).then((r) => r.text()),
    onEvent: (event) => {
      if (event.type === 'oa:widget-click') openDrilldown(event.widgetId, event.datumKey);
    },
  });

  embed.setFilters({ 'f:region': 'North' });
  embed.setTheme('dark');
  embed.refresh();
  // embed.destroy() removes the frame and its listener.
</script>
```

Options:

| Option | |
|---|---|
| `container` | Element or selector to put the frame in |
| `url` | The embed URL (see below) |
| `hostOrigin` | Optional. The origin of the Open Artifact instance that serves the frame. Defaults to the origin of `url` and must match it. `embed.js` sends messages only to this origin and accepts messages only from the frame's window at this origin. |
| `getLaunchToken` | Optional. `() => string \| Promise<string>`. Called when the frame says it isn't signed in (`oa:ready` with `signedIn: false`) and again on `oa:session-expired`. After three launches in a row that don't end in `oa:signed-in`, it stops asking and reports `oa:error` with code `launch_gave_up`. |
| `onEvent` | Optional. Receives every event below. |
| `height`, `title` | Optional. The frame's starting height in pixels (default 400) and its `title`. |

`embed.js` resizes the frame from `oa:resize` on its own. Commands sent before `oa:ready` are queued and delivered once the frame is ready.

### The embed URL

`{base}/embed/:id?host=<hostId>&theme=light|dark&filters=<json>&chrome=none`

| Parameter | |
|---|---|
| `:id` | The artifact's id or slug. Dashboards are live; docs are shown read-only. |
| `host` | Your `hostId`. This decides `frame-ancestors` and which origins the frame talks to. |
| `theme` | `light` or `dark`. Leave it out to follow the viewer's setting. |
| `filters` | URL-encoded JSON of filter id to value, e.g. `{"f:region":"North"}`. Values have the same shape as `oa:set-filters`. |
| `chrome=none` | Also hides the dashboard's title and the "Open in Open Artifact" link. The app's own chrome (sidebar, top bar) is never shown in an embed. |

### The handshake (cross-origin frame mode)

1. The frame loads `{base}/embed/:id?host=acme` and posts `oa:ready` to each of your registered origins by name, never to `*`.
2. Your page checks `event.origin` and replies `{ type: 'oa:launch', launch_token }` to the frame's origin. Send the single-use 60-second launch token, never a session token.
3. The frame checks that the message came from its parent window at a registered origin, then exchanges the token itself at `POST {base}/auth/host/launch` with `delivery: "token"`. It keeps the returned session token in memory only: never in storage, a cookie or a URL. It sends that token as a bearer on API calls and as the token of its live-editing socket, then posts `oa:signed-in`.
4. A session lasts 8 hours. When the server refuses the token, or shortly before it runs out, the frame drops it, posts `oa:session-expired` and waits for a new `oa:launch` (go back to step 2). `POST {base}/api/v1/hosts/sessions/revoke {sub}` ends a person's sessions early.

A public dashboard renders without a launch. A dashboard the person can't open shows "Waiting for sign-in…" until a launch arrives.

### Messages

Every message is a plain object with a `type`.

Events, from the frame to your page:

| Type | Fields | When |
|---|---|---|
| `oa:ready` | `artifactId`, `signedIn`, `protocol: 1` | Once the frame is listening and knows whether a cookie signs it in |
| `oa:signed-in` | `expiresAt` | A launch token was exchanged |
| `oa:session-expired` | | The in-memory session ended; send a new `oa:launch` |
| `oa:resize` | `height` (CSS pixels) | The content's height changed (ResizeObserver, debounced to 100 ms) |
| `oa:filters-changed` | `filters` (filter id to value) | The viewer or your page changed the filters |
| `oa:widget-click` | `widgetId`, `datumKey?` | A click inside a widget; `datumKey` is the bar, slice or row clicked |
| `oa:comment-created` | `threadId`, `commentId`, `isReply` | Somebody wrote a comment on the open artifact (signed-in frames only). It carries ids, not text. |
| `oa:error` | `code`, `message` | A launch was refused. `code` is the reason, e.g. `replayed`, `expired`, `wrong_audience`, `workspace_not_allowed`. |

Commands, from your page to the frame:

| Type | Fields | |
|---|---|---|
| `oa:launch` | `launch_token` | Sign in (step 2 above) |
| `oa:set-filters` | `filters` | Replaces the filter values. Unknown filters and malformed values are dropped. `{}` resets to the defaults. |
| `oa:set-theme` | `theme`: `light` or `dark` | |
| `oa:refresh` | | Reloads the data. Datasets with a pull source are refreshed from your data endpoint first. |

The frame ignores anything that isn't one of these commands, isn't from its parent window, or isn't from a registered origin.

Filter values by filter type:

| Filter type | Value |
|---|---|
| `select`, `search` | `"North"` |
| `multi_select` | `["North", "South"]` |
| `date_range` | `{"preset": "last_30_days"}` or `{"from": "2026-01-01", "to": "2026-03-31"}` |
| `number_range` | `{"min": 100, "max": 5000}` |
| any type | `null` means no filter, even where the filter has a default |

### If you write your own host side instead of using embed.js

- Listen before you set the frame's `src`.
- Accept a message only when `event.source === iframe.contentWindow` and `event.origin` is the frame's origin.
- Post with that origin as `targetOrigin`, never `*`.

## Current limits

- In cross-origin frame mode the session exists only as a bearer token. Things the browser loads by address can't send it: stored images (`/api/assets/…`) on a private doc or dashboard, and HTML artifacts embedded inside a doc. Those show only when they're public, or in same-origin cookie mode.
- An embedded doc is read-only, and the embed has no comment UI. `oa:comment-created` reports comments written elsewhere, such as in the app or by an agent.
- Host tokens work on the REST API (`{base}/api/...`), not on `{base}/mcp`. Your backend and its agents call the REST endpoints with the access token from client credentials. `/mcp` is for people connecting their own assistant (Claude, ChatGPT), and it accepts only tokens issued by its own OAuth sign-in.
