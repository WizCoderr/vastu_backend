import { InlineKeyboard } from 'grammy';
import { approveDeviceRequest, rejectDeviceRequest } from './device.service';

/**
 * Approve / Reject buttons on the Telegram "new device login request" alert.
 * Approving logs the student's current device out, so it takes a second tap
 * to confirm; rejecting is harmless (the student can ask again) and is one tap.
 *
 * Callback data (Telegram allows 64 bytes): `devreq:<action>:<requestId>`.
 */
const PREFIX = 'devreq';
export const DEVICE_REQUEST_CALLBACK = /^devreq:(approve\?|approve!|reject|back):([A-Za-z0-9-]{1,40})$/;

type Action = 'approve?' | 'approve!' | 'reject' | 'back';

const data = (action: Action, requestId: string) => `${PREFIX}:${action}:${requestId}`;

export function deviceRequestKeyboard(requestId: string): InlineKeyboard {
    return new InlineKeyboard()
        .text('✅ Approve', data('approve?', requestId))
        .text('❌ Reject', data('reject', requestId));
}

function confirmApproveKeyboard(requestId: string): InlineKeyboard {
    return new InlineKeyboard()
        .text('✅ Yes, approve', data('approve!', requestId))
        .text('↩ Back', data('back', requestId));
}

export interface DeviceRequestActionResult {
    /** Short toast shown to the person who tapped. */
    toast: string;
    /** Show the toast as a pop-up the admin must dismiss. */
    alert?: boolean;
    /** New buttons for the alert, or 'remove' once the request is decided. */
    keyboard?: InlineKeyboard | 'remove';
    /** Posted as a reply to the alert so the chat keeps a record of who decided. */
    reply?: string;
}

const escapeHtml = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Handles a button tap. `actor` is the Telegram user, recorded as the approver. */
export async function handleDeviceRequestAction(
    callbackData: string,
    actor: { telegramUserId: number; displayName: string },
): Promise<DeviceRequestActionResult> {
    const match = DEVICE_REQUEST_CALLBACK.exec(callbackData);
    if (!match) return { toast: 'Unknown action', alert: true };

    const action = match[1] as Action;
    const requestId = match[2];
    const who = escapeHtml(actor.displayName);
    const decidedBy = `telegram:${actor.telegramUserId}`;

    switch (action) {
        case 'approve?':
            return {
                toast: 'Approving logs out their current device. Tap "Yes, approve" to confirm.',
                keyboard: confirmApproveKeyboard(requestId),
            };
        case 'back':
            return { toast: 'Cancelled', keyboard: deviceRequestKeyboard(requestId) };
        case 'approve!':
        case 'reject': {
            const result =
                action === 'approve!'
                    ? await approveDeviceRequest(requestId, decidedBy)
                    : await rejectDeviceRequest(requestId, decidedBy);

            if (!result.ok) {
                // 404/409: already decided (here or in the admin panel) — drop the stale buttons.
                if (result.status === 409) {
                    return { toast: 'This request was already handled.', alert: true, keyboard: 'remove' };
                }
                if (result.status === 404) {
                    return { toast: 'This request no longer exists.', alert: true, keyboard: 'remove' };
                }
                return { toast: result.error, alert: true };
            }

            return action === 'approve!'
                ? {
                      toast: 'Approved',
                      keyboard: 'remove',
                      reply: `✅ <b>Approved</b> by ${who}. The new device can log in now; the old one has been logged out.`,
                  }
                : {
                      toast: 'Rejected',
                      keyboard: 'remove',
                      reply: `❌ <b>Rejected</b> by ${who}.`,
                  };
        }
    }
}
