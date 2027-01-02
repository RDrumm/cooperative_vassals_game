# UI guide (#601)

How screens are laid out and how they behave. How they look is in `docs/style.md`. Read this for any work on what the
player sees, and check that work against it.

Every rule is the designer's decision, from their feedback in the issue named with it.

| Rule | Source |
|------|--------|
| A warning is a quiet mark on the button that leads to it, with the details inside. | #509 |
| Goal, not a hard rule: things that come up again and again (like goods) are shown as icons, not written out in sentences. | #504 |
| A button stays where it is while you use it. Nothing that changes around it moves it. | #588 |
| Say how long is left, not at what game time. No seconds. | #556 |
| On the map (not in menus and panels), add no second mark (number, outline) where colour already tells it. | #589, #556 |
| Don't offer an action that is already done or queued. | #589 |
| A box with nothing left to do closes by itself. | #553 |
| The screen reacts while you hold or drag, not only when you let go. | #556 |
| A new mark or icon says what it is somewhere a player can find it. | #543 |

## Adding a rule
When the designer gives new feedback of this kind, ask them whether it becomes a rule. Only on a yes is it added here,
with its source, in the same PR as the change it came with.
