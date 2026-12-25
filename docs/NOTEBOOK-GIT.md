# Committing notebooks without outputs

When you commit a Jupyter notebook (`.ipynb`), PyLab saves only your code and text. Outputs stay out of git:
printed text, tables, plots and errors. The run numbers next to each cell (`[1]`, `[2]`…) stay out too.

This happens automatically. You do not need to clear outputs before committing.

## What you see

| You do this | What happens |
|---|---|
| Run cells, then commit | The commit contains the notebook without outputs. Your notebook keeps showing the outputs. |
| Only re-run cells (code unchanged) | The notebook does **not** appear as changed on the Git page, so there is nothing to commit. |
| Change code or markdown | The notebook appears as changed. The diff shows only your code and text changes. |
| Look at a commit or a pull request | Notebooks in it have no outputs. |

## Committing from the Git page

1. Open the project and go to the **Git** tab.
2. Open **Changes**. Under **Changed files**, tick the notebooks you want to commit. Notebooks whose only
   change is their outputs are not listed.
3. Write a commit message and click **Commit N file(s)**.

## Committing from the terminal

Open the **Terminal** tab and use git as usual:

```bash
git add analysis.ipynb
git commit -m "Clean up the analysis"
```

Outputs are removed here too. `git status` and `git diff` ignore output-only changes.

> On the Git page, a notebook whose only change is its outputs is never shown. In the terminal, `git status`
> can still list such a notebook as modified, because git sees that the file size changed. `git diff` shows
> nothing for it, and committing it changes nothing. Run `git add <notebook>` and it disappears from the list.

## Getting outputs back after a checkout or pull

When git writes a notebook into your project, it writes the saved version, which has no outputs. This happens
when you:

- switch branches,
- pull changes,
- discard your changes to a notebook,
- restore an older version of a notebook.

To get the outputs back, open the notebook and run the cells again (**Run all** in the notebook toolbar).

## Keeping outputs for a particular notebook

Sometimes you want outputs in git, for example a notebook that serves as a report. Turn the filter off for
that file with a line in `.gitattributes` at the project root:

```
report.ipynb -filter
```

To keep outputs for every notebook in a folder:

```
reports/*.ipynb -filter
```

Commit `.gitattributes` together with the notebook. Every other notebook is still committed without outputs.

## Questions

**Are my outputs deleted?**
No. They stay in the notebook in your project. Only the copy saved in git leaves them out.

**What else is removed?**
Cell run times and a few display flags that change on every run, such as whether an output is collapsed or
scrolled. Your cell tags and other cell settings are kept.

**I committed notebooks with outputs before this feature existed.**
They are still in the old commits. The next time you commit such a notebook, its outputs are removed from
the new version.

**A commit failed with an error that mentions `pylab-nbstrip`.**
The tool that removes outputs could not run, so the commit stopped instead of saving the outputs. Tell your
administrator: the platform's Python installation is probably missing or broken (`PYTHON_BIN` in the backend
`.env`).

**The file is not a valid notebook (broken JSON).**
It is committed exactly as it is, so it never blocks your commit.

---

For how this works inside the platform, see
[DEVELOPER.md: Notebook outputs and git](DEVELOPER.md#notebook-outputs-and-git).
