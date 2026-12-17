# Directives tour

:::callout{emoji=💡 color=blue}
Warnings and tips go in a **callout**.

- It can hold lists
:::

:::toggle{title="Optional detail"}
Hidden until opened.
:::

:::toggle{title="Toggle heading" level=2}
Body under a toggle heading.
:::

::::columns
:::column
Left side with *emphasis*.
:::

:::column
Right side.

:::callout{emoji=⚠️ color=red}
Nested callout.
:::
:::
::::

::toc

::embed{url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"}

::bookmark{url="https://example.com/post" title="A post"}

::doc{id=art_AbC123 title="Launch plan"}

::page{id=art_Child99 title="Research notes"}

::artifact{id=art_Html55}

::video{src=/api/assets/ast_video1 name=demo.mp4}

::audio{src=/api/assets/ast_audio1}

::file{src=/api/assets/ast_file1 name="Q1 report.xlsx" size=20480}

::pdf{src=/api/assets/ast_pdf1 name=contract.pdf}

::image{src=/api/assets/ast_img1 alt=Chart caption="Revenue by month" width=480 align=center}

$$
E = mc^2
$$

Inline maths $a^2 + b^2 = c^2$ sits in a sentence, while prices like $5 and $10 stay text.

```mermaid
graph TD
  A --> B
```

```ts
const x: number = 1;
```

Ping @[Ada Lovelace](ada@example.com) before @date(2026-12-20) about :color[the red bit]{color=red} and :hl[a green highlight]{color=green} and ==a yellow one==.
