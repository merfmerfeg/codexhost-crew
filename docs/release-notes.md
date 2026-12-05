# Crew 1.1.5

The coordinator now asks CodexHost for a one-time notification whenever it assigns work or sends a role a follow-up. Once its own work is done, the coordinator can end its turn while the role continues. The stage stays active in the Crew panel.

When the role finishes or asks a question, the coordinator resumes and reads the thread before deciding what to do next. It reads a result immediately if the role has already stopped. If the notification times out while work is still running, the coordinator renews the watch.

Update Crew from **Plugins → Marketplace**. New runs use the revised coordinator instructions.
