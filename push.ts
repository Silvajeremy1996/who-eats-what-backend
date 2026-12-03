/**
 * PUSH — backend stub (token registry + log-only sender).
 * ============================================================================
 * Mirrors the app's push contract (app/src/services/push.ts): each phone
 * registers a push token at first launch; starting a round sends the
 * partner an invite that must land EVEN IF THEIR APP IS CLOSED, as a plain
 * notification (simple icon, no character), deep-linking into the round.
 *
 * STUB STATE: tokens live in memory; sendPush only LOGS the payload it
 * would send. No Firebase / FCM / APNs account exists yet.
 * TODO(real-push): deliver via FCM (Android) + APNs (iPhone) using the
 * registered token's platform; keep this interface unchanged.
 */

export type InviteKind = 'dinner' | 'snack';

export interface PushPayload {
  kind: InviteKind;
  roundId: string;
  title: string;
  body: string;
}

export interface PushTokenRecord {
  deviceId: string;
  token: string;
  platform: 'android' | 'ios' | 'unknown';
  registeredAt: string;
}

export interface PushService {
  registerToken(
    deviceId: string,
    token: string,
    platform: PushTokenRecord['platform'],
  ): PushTokenRecord;
  tokenFor(deviceId: string): PushTokenRecord | null;
  /** Send one payload to one device. Stub: logs only, reports not sent. */
  sendPush(deviceId: string, payload: PushPayload): Promise<{ sent: boolean; stub: true }>;
}

class StubPushService implements PushService {
  private tokens = new Map<string, PushTokenRecord>();

  registerToken(
    deviceId: string,
    token: string,
    platform: PushTokenRecord['platform'],
  ): PushTokenRecord {
    const record: PushTokenRecord = {
      deviceId,
      token,
      platform,
      registeredAt: new Date().toISOString(),
    };
    this.tokens.set(deviceId, record);
    return record;
  }

  tokenFor(deviceId: string): PushTokenRecord | null {
    return this.tokens.get(deviceId) ?? null;
  }

  async sendPush(
    deviceId: string,
    payload: PushPayload,
  ): Promise<{ sent: boolean; stub: true }> {
    const record = this.tokens.get(deviceId);
    // Log the intent only — never log the token itself.
    console.log(
      `[push:stub] would send to device ${deviceId} ` +
        `(registered: ${record ? 'yes' : 'no'}): "${payload.title}" — ${payload.body} ` +
        `[kind=${payload.kind} round=${payload.roundId}]`,
    );
    // TODO(real-push): FCM/APNs delivery goes here.
    return { sent: false, stub: true };
  }
}

export const pushService: PushService = new StubPushService();

/** Invite copy, kept in sync with the app's push service. */
export function invitePayload(kind: InviteKind, roundId: string): PushPayload {
  return kind === 'dinner'
    ? {
        kind,
        roundId,
        title: 'Dinner time 🍽️',
        body: 'Your partner started a dinner round — come pick your food!',
      }
    : {
        kind,
        roundId,
        title: 'Snack round 🍿',
        body: 'Your partner is feeling hungry — come play for a snack!',
      };
}
