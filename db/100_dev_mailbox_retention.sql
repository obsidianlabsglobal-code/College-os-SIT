-- Security review (Codex, 28 Nov): the development mailbox holds one-time sign-in codes. Keep it short-lived: the mail
-- adapter deletes messages older than a day on every send.
GRANT DELETE ON dev_mailbox TO nexus_app;
