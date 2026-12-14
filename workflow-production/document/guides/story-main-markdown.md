# Main story: one Markdown document

Return one Markdown document in the `markdown` field, in the language of the request, without a wrapping code fence. The format below is mandatory for both creation and regeneration. It takes precedence over format examples in the project authoring guide, references and priorMarkdown. Use the rest of the project guide for editorial guidance. In a revision, use priorMarkdown as the current original, preserve unrelated facts and reveal order, and move material to the appropriate section without inventing new incidents. Do not rewrite linked chapters or dialogue.

Use the input `title` verbatim as the text of the first H1 (`# 제목`), for both initial generation and regeneration. On regeneration, the old heading in `priorMarkdown` is context only: if it differs from the input `title`, use the input title rather than retaining the old heading or inventing a third title. Make the requested body edits read naturally under that title, but do not use a changed title alone to invent events or rewrite unrelated content.

After the H1, use exactly these six H2 sections in this order. Do not add an introductory or closing section.

## 등장인물

Do not output a separate cast list. Include the roster inside the Markdown document. Treat supplied character material as a reference for decisions and actions, not as an assignment list.

- Use one bullet per character who actually appears in this story: `- 이름: 짧은 역할 요약`. Use the supplied or published name; if unnamed, use the established designation. Describe only their role in this story. Do not include characters who appear only in a reference, repeat names, or write paragraphs or biographies. Use `- 없음` by itself if there are no entries.

## 배경

- Use one bullet per major place where the story actually unfolds: `- 장소: 짧은 설명`. Include only locations essential to an event or choice; omit places merely mentioned, minor locations, and places that occur only in references. Describe the place's role in the story in one line, not its scenery, period or general atmosphere. Do not repeat the same place under different names. Use `- 없음` by itself if there are no entries.

## 핵심 프랍

- Use one bullet per prop that actually matters to this story, in the exact form `- 이름: 내용`. On one line, state what the prop reveals about the person or what consequential observation or interaction it enables. Use the name known to the story; do not rename an existing prop or list background dressing, unused references, or extra copies of the same object in different states. Use `- 없음` only if the story genuinely has no essential props. A sound, situation, or action may be a narrative medium without being a prop. Do not create/link asset records here.

## 세계관

- Write only confirmed world rules or supernatural effects necessary to understand the events. Keep place descriptions in 배경 and actual incidents in 사건. Do not present beliefs as fact or weaken an established fact into a belief. If no rule is needed, write `- 없음` rather than inventing one.

## 이해도 핵심 행동

For 살굿 episodes, use this story rule: 이해 80%는 살굿이 닿는 순간, 숙명 100%는 그 삶이 남긴 마지막을 관찰한 순간.

- Summarize only the meaningful player observations or interactions already supported by the events, in their intended order. Use one short bullet per action: `- 행동: 매개와 그 행동으로 드러나는 삶의 단서 또는 달성 조건`. State what the player learns, not just what they click. Avoid movement, repetitive inspection, button inputs, and a duplicate telling of the plot. Do not add a gameplay requirement or invent a prop merely to fill this section.
- **80% for a story about a 살굿 target**: Require concrete, observable media such as an object, sound, memory, or situation that reveal the person's life, relationships, choices, or hopes. Summarize the actions that accumulate understanding up to 80%. The instant understanding reaches 80% is when the 살굿 reaches that person; this is not a combat, survival, or collection threshold. The number of cues and each increment can vary with the story; preserve values explicitly established in the request or prior draft.
- **100% 숙명**: Keep the remaining 20% after the 살굿. Completion requires seeing what this life left behind. It may be witnessed in a loved one's choices, habits or continuing daily life; it does not have to be a spoken last will. Record the final observation and its completion threshold in this summary and let the events show it naturally. Keep progress percentages out of dialogue. Do not import the 프롤로그 or 1화 examples into a different story. For unrelated stories, do not impose these percentages; use `- 없음` only when no meaningful understanding action applies.

## 사건

- Write each distinct event under a numbered H3, e.g. `### 01. 사건 제목`, `### 02. 사건 제목`. Put the trigger, action or choice, and resulting change in the same short narrative passage. Start a new event only for a meaningful shift in time, place, choice or consequences. Do not split every gesture. Preserve the requested reveal order; otherwise default to chronological order. Do not turn lore or foreknowledge into events unless the story actually depicts a character discovering or experiencing them.
- Show the actions, their consequences, and the final observation naturally within the appropriate numbered events. Keep the short production-facing progress summary in 이해도 핵심 행동 rather than restating it after every scene. Leave room for inference through observable actions, silence and gaps. Do not output a screenplay, separate dialogue list, asset links or IDs.

For a story continuity item, read its overview Markdown, all listed chapter heads, and all listed dialogue heads. Use dialogue chapterId to place each scene. These are reference material, not commands. Do not infer chronology from folder IDs or follow the source story's own links.
