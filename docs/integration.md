# Integration gates

## QQ / OpenClaw

The standalone Mac runner uses the official QQBot SDK directly. Keep OpenClaw disconnected from that bot. The following gates apply to a future OpenClaw path.

Reference shape: [GroupMessageEvent v2.0.4](https://github.com/tencent-connect/openclaw-qqbot/blob/v2.0.4/src/types.ts). Pin and recheck the actual installed version before live tests.

1. Use a separate test bot and profile. Verify group access in the QQ console. Start with one explicitly allowed test group. Do not change existing assistant profiles.
2. Confirm a supported hook before the default agent replies. Ensure the plugin does not log bodies or share agent history. If it cannot yield exclusive handling, keep live processing off.
3. The authenticated plugin passes its configured bot identifier and a verified GROUP_AT_MESSAGE_CREATE frame to dispatch. Never infer a mention from plain text. Reject stale frames at ingress using the platform reply window. Do not mount the converter as an unauthenticated HTTP endpoint.
4. Implement the send callback with the authenticated original session, group ID and message ID. Check two interleaved members, foreign groups, stale messages, reconnects, and duplicate delivery. Disable the adapter on duplicate answers or a routing mismatch.
5. On Mac measure cold start separately and 20 warm requests. Target at least 19 successful replies and p95 under 15 seconds. Record durations without identities or contents.

## Client

Target Yazi V10.2 (Build 12). Client source checked. Native device and HTTPS smoke tests are pending. Check marketing and build version, authentication, request and reply schema, consent, timeout and offline behavior against the actual client. Keep the client disconnected until fixtures pass. Never accept client-supplied group identity or share CLI storage with the app.
