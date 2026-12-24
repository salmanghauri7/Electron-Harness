# Grill checklist

This file is the authoritative list of questions the grill phase asks for every run, in order. Every item ends the grill answered, marked `n/a` with a reason, or listed as a non-blocking open item.

Edit it: remove items that don't apply to this project, add items you want asked every time. Items are matched by their order and heading text, so keep a short `## N. Title` line per item. Numbering doesn't have to be gap-free.

## 1. Processes and IPC

Which process changes (main / preload / renderer); any new IPC channel. For a new channel, where the handler lives, how the preload exposes it, and which renderer callers use it.

## 2. Empty, loading and error states

For each surface the change touches: what is shown when the data is empty, while loading, and when the backing call fails.

## 3. Offline and API failure

What the user sees if the network or the underlying service is unavailable, and whether anything retries automatically.

## 4. Persisted data and settings

What is written to disk or settings, where, and in what shape. For schema changes: how existing users' data is migrated and what happens on a downgrade.

## 5. Windows and lifecycle

Multi-window behaviour, tray/menu changes, dock reopen, app quit and auto-update interaction (if the app uses auto-update).

## 6. Platform differences

Where Windows, macOS and Linux behave differently (paths, shortcuts, menus, native dialogs, packaging) and which the change has to account for.

## 7. Internationalisation, keyboard, accessibility

Strings that need translation, keyboard shortcuts added or changed, screen-reader labels, focus order, contrast.

## 8. Large data

Behaviour with the largest realistic input the app sees in production: lists, files, search results. Memory, pagination, virtualisation.

## 9. Permissions and roles (if the app has them)

Which user roles see or trigger the change, and what each sees for the cases above.

## 10. Root cause (fixes only)

What the root cause is, not just the symptom. Other instances of the same pattern in the codebase, each either in scope or recorded as a follow-up.
