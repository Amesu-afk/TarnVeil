package ru.tarnveil.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class NotificationThreadTest {
    @Test
    public void secretNotificationsNeverOfferAnInlineReply() {
        assertFalse(TarnVeilMessagingService.supportsInlineReply("secret"));
        assertTrue(TarnVeilMessagingService.supportsInlineReply("main"));
        assertTrue(TarnVeilMessagingService.supportsInlineReply(null));
    }

    @Test
    public void notificationThreadDefaultsToMain() {
        Map<String, String> data = new HashMap<>();
        assertEquals("main", TarnVeilMessagingService.threadOf(data));
        data.put("thread", "secret");
        assertEquals("secret", TarnVeilMessagingService.threadOf(data));
        data.put("thread", "unknown");
        assertEquals("main", TarnVeilMessagingService.threadOf(data));
    }

    @Test
    public void readReceiptUsesTheMatchingDmStream() {
        assertEquals("dm", NotificationActionReceiver.readKind("main"));
        assertEquals("dm_secret", NotificationActionReceiver.readKind("secret"));
        assertEquals("dm", NotificationActionReceiver.readKind(null));
    }

    @Test
    public void oldEncryptedNotificationActionsWithoutThreadFailClosed() {
        assertFalse(NotificationActionReceiver.canAcceptInlineReply(null, true));
        assertTrue(NotificationActionReceiver.canAcceptInlineReply("main", true));
        assertTrue(NotificationActionReceiver.canAcceptInlineReply(null, false));
    }
}
