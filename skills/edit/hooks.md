# Several openings for one reel

Each opening is a small project of its own, with its own cuts, titles and look. The rest of the reel is made once and shared.

1. Finish the main reel first.
2. For each clip: `T hook <name> <video> --name <short-name>`. It prints the new project's name and transcript. Edit that project like any other: takes, spelling, plan. Keep it short, and give each opening a different first picture or title, or they cannot be compared.
3. Choose the word of the main reel where it takes over, normally the first word after its own opening line. It must begin a caption; the command names the nearest ones if it does not.
4. `T hooks <name> --from <word id>` in the background. It writes one video per opening to `projects/<name>/hooks/` and measures each.

The song of the main reel runs through the whole video. Without one, the opening keeps its own. Listen across the join, or ask the user to.

After a change to the reel or to an opening, run `T hooks <name>` again.
