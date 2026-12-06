---
title: Welcome to the fixture vault
date: 2026-09-01
priority: 2
done: false
ratio: 0.75
aliases: [Start here, Home]
tags: [fixture, onboarding]
related: ["[[Budget]]", "[[Launch Plan]]"]
owner: "[[People/Ana Lopez]]"
meta:
  source: synthetic
  version: 1
empty:
---
# Welcome

This synthetic vault exercises Brief's Obsidian reader. It links to [[Launch Plan|the launch plan]], to [[Projects/Budget]] by folder, to a note that does not exist, [[Nowhere Note]], and to [[Budget]], which two notes share.

A heading link: [[Launch Plan#Risks]]. A block link: [[Launch Plan#^risk-list]].

%%A private reminder in a comment: Search and Ask never see this.%%

%%
A multi-line comment.
It spans lines and hides [[Hidden Link]].
%%

Inline tags: #fixture/nested #quokkafixture and a number that is not a tag: #2024.

Embeds: ![[photo.png]] ![[clip.webm]] ![[report.pdf]] ![[Launch Plan]]

Dataview syntax stays text:

Status:: active
- [ ] Ship the fixture 📅 2026-10-01 ⏫
- [x] Write the welcome note [completion:: 2026-09-02]

```dataview
TABLE file.day FROM #fixture
```

Code keeps its syntax literal: `[[Not A Link]]`, `#not-a-tag` and `%%not a comment%%`.

```
%% still not a comment %%
[[Also Not A Link]]
```
