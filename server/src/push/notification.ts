/**
 * The one place that decides what a push says (architecture F1, WL-10). The text is fixed and generic: it never
 * carries a message body, a sender, a seat number or any game detail. The only variable part is the game id, which
 * the app needs to open the right game and which the recipient already knows.
 */

/** The fixed notification title and text. A test pins these and checks nothing else reaches the payload. */
export const NOTIFICATION_TITLE = "Cooperative Vassals";
export const NOTIFICATION_TEXT = "A message has arrived";

/** The Android notification channel the app creates (with vibration); the client wrapper uses the same id. */
export const NOTIFICATION_CHANNEL_ID = "messages";

/** The `type` the app reads from the tap data to open the inbox. */
export const MESSAGE_RECEIVED_TYPE = "message_received";

/** What a sender implementation is asked to deliver to one device. Built only by `messageReceivedPush`. */
export interface PushNotification {
  title: string;
  body: string;
  channelId: string;
  /** Tap data for the app; string values only, as FCM requires. */
  data: { type: string; game_id: string };
}

/** The push for a message that has just reached its recipient's hold. Takes the game id and nothing else. */
export function messageReceivedPush(gameId: string): PushNotification {
  return {
    title: NOTIFICATION_TITLE,
    body: NOTIFICATION_TEXT,
    channelId: NOTIFICATION_CHANNEL_ID,
    data: { type: MESSAGE_RECEIVED_TYPE, game_id: gameId },
  };
}
