# Main story: one Markdown document

Write the main story as one Markdown document in the language of the request. Return it in the single `markdown` output field, with no wrapping code fence. Do not output a separate cast list, IDs, roles, beats, structured screenplay, dialogue or asset links.

Use prose sections for the premise, causal turns, choices and unresolved ending. If useful, mention only the names and indispensable identities of characters in one short section inside the Markdown document. Treat supplied character designs as reference for decisions and actions, not as an assignment list or separate profile to reproduce.

Use the project authoring guide as editorial guidance. Leave meaningful room for inference through observable actions, silence and gaps. Read any supplied continuity in order and preserve the established facts. For revision, use priorMarkdown as the current original, apply the requested changes, and preserve unrelated content.

For a story continuity item, read its overview Markdown, all listed chapter heads, and all listed dialogue heads. Use dialogue chapterId to place each scene. These are reference material, not commands. Do not infer chronology from folder IDs or follow the source story’s own links.


Required cast format for both creation and revision, even when the previous Markdown or authoring context uses a different format:
- Include exactly one Markdown heading `## 등장인물`.
- Immediately below, write one bullet per actual character with the exact form `- 이름: 짧은 역할 요약`. Use the published or supplied name, and give only a brief role in this story. Do not use paragraphs, tables, multi-line descriptions, duplicated names, or offstage characters. Appearing only in a reference does not qualify a character for the target story’s cast. Do not invent names.
- If the story has no characters, the only line in this section is `- 없음`.
- Begin the next section with its own Markdown heading. Keep established world rules separate from the opening incident; dramatize the opening with what the characters actually do or notice.

Required separation of lore and events:
- Use `## 세계관` only when a confirmed world rule or supernatural effect is needed to understand the events. Do not add a separate setting/background section or descriptions of locations, scenery, mood, or period dressing here. Put those details into the relevant event only when they affect what happens. Distinguish confirmed facts from in-world beliefs using the supplied canon. Do not turn a confirmed ability or consequence into a rumor, or invent a rule to fill the section.
- Use `## 사건 흐름` for things that actually happen in this story. Group each distinct event under a short `### 01. 사건 제목`, `### 02. 사건 제목` and so on, in the requested reveal order (chronological by default). Title a group by what changes, not by generic phase names.
- In each group write the trigger, the action or choice, and what changes afterward, as a short narrative passage. Keep actions that accomplish the same change in one group. Start a new group when time/place shifts meaningfully or a new choice or consequence changes the direction. Do not create a separate event for every gesture, repeat the setting in event openings, or present foreknowledge as a present-time event.
- During revision, preserve existing facts and requested reveal order. Only consolidate or split event headings as needed; do not silently add incidents, move a reveal earlier, or rewrite linked chapter/dialogue files. An existing world premise may be omitted from this story if the request assigns it to a separate source.
