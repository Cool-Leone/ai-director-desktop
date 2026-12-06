# 文字透明度三档统一 — 详细映射表

> 审计快照：src 下 19 个 CSS 文件，dark 主题 `color:` 声明 1320 条、153 种灰值；light 主题 112 种。本文档仅作规范参考，未改动任何样式。

## 1. 目标 token

```css
:root {
  /* dark 主题：白色基色 + 透明度 */
  --text-1: rgb(255 255 255 / 1);     /* 主标题/正文/按钮主文案/选中态  对比度 18.4:1 */
  --text-2: rgb(255 255 255 / .68);   /* 说明/副标题/标签/未选中态      对比度  8.9:1 */
  --text-3: rgb(255 255 255 / .44);   /* 占位符/计数/辅助提示/弱文字    对比度  4.4:1 */
}
:root[data-theme="light"] {
  /* light 主题：黑色基色 + 同样三档透明度 */
  --text-1: rgb(0 0 0 / 1);
  --text-2: rgb(0 0 0 / .68);
  --text-3: rgb(0 0 0 / .44);
}
```

在 #141414 上三档叠加后的等效 hex：T1 #ffffff、T2 #b4b4b4、T3 #7b7b7b。
现有局部变量（--library-bar-muted、--stage-muted 等 13 个）建议改为引用这三档。

## 2. 现有灰值 → 档位映射（dark 主题，按亮度排序）

| 现值 | 等效透明度 | 映射档 | 声明数 | 主要出现文件 |
|---|---|---|---|---|
| `#ffffff` | 100% | T1 主要 100% | 76 | styles.css×64 storyboardPlan2d.css×4 |
| `white` | 100% | T1 主要 100% | 8 | storyboardPlan2d.css×4 imageEditing.css×2 |
| `#f8f8f8` | 97% | T1 主要 100% | 3 | styles.css×3 |
| `#f7f7f7` | 97% | T1 主要 100% | 4 | styles.css×4 |
| `#f6f6f6` | 96% | T1 主要 100% | 8 | styles.css×7 editWorkspaceLayout.css×1 |
| `#f5f5f5` | 96% | T1 主要 100% | 11 | styles.css×9 editCover.css×2 |
| `#f4f4f4` | 95% | T1 主要 100% | 16 | styles.css×12 storyboardPlan2d.css×3 |
| `#f3f3f3` | 95% | T1 主要 100% | 18 | styles.css×18 |
| `#f2f2f2` | 94% | T1 主要 100% | 5 | styles.css×5 |
| `#f1f1f1` | 94% | T1 主要 100% | 9 | styles.css×8 editTimelineSwitcher.css×1 |
| `#f0f0f0` | 94% | T1 主要 100% | 6 | styles.css×6 |
| `#efefef` | 93% | T1 主要 100% | 11 | styles.css×10 editAssetChapters.css×1 |
| `#eeeeee` | 93% | T1 主要 100% | 42 | styles.css×37 chapterSummary.css×2 |
| `#ededed` | 92% | T1 主要 100% | 11 | styles.css×10 MusicGenerator.css×1 |
| `#ececec` | 92% | T1 主要 100% | 10 | styles.css×4 imageEditing.css×2 |
| `#ebebeb` | 91% | T1 主要 100% | 9 | styles.css×6 editTimelineSwitcher.css×2 |
| `#eaeaea` | 91% | T1 主要 100% | 7 | styles.css×7 |
| `#e9e9e9` | 91% | T1 主要 100% | 22 | styles.css×18 chapterSummary.css×2 |
| `#e8e8e8` | 90% | T1 主要 100% | 20 | styles.css×17 smartPrevis.css×2 |
| `#e7e7e7` | 90% | T1 主要 100% | 31 | styles.css×27 editCover.css×1 |
| `#e6e6e6` | 89% | T1 主要 100% | 16 | styles.css×16 |
| `#e5e5e5` | 89% | T1 主要 100% | 27 | styles.css×21 customPromptLibrary.css×3 |
| `#e4e4e4` | 89% | T1 主要 100% | 9 | styles.css×7 chapterSummary.css×1 |
| `#e3e3e3` | 88% | T1 主要 100% | 9 | styles.css×9 |
| `#e2e2e2` | 88% | T1 主要 100% | 5 | MusicGenerator.css×2 storyboardScene3d.css×2 |
| `#e1e1e1` | 87% | T1 主要 100% | 9 | storyboardPlan2d.css×3 storyboardHouse.css×2 |
| `#e0e0e0` | 87% | T1 主要 100% | 8 | styles.css×7 chatMessageText.css×1 |
| `#dfdfdf` | 86% | T1 主要 100% | 4 | editAssetChapters.css×2 imageEditing.css×1 |
| `#dedede` | 86% | T1 主要 100% | 5 | styles.css×5 |
| `#dddddd` | 86% | T1 主要 100% | 11 | styles.css×9 customPromptLibrary.css×1 |
| `#dcdcdc` | 85% | T1 主要 100% | 1 | styles.css×1 |
| `#dbdbdb` | 85% | T1 主要 100% | 4 | imageEditing.css×2 styles.css×2 |
| `#dadada` | 84% | T1 主要 100% | 5 | styles.css×5 |
| `#d9d9d9` | 84% | T2 次要 68% | 4 | styles.css×4 |
| `#d8d8d8` | 83% | T2 次要 68% | 6 | styles.css×4 imageEditing.css×2 |
| `#d7d7d7` | 83% | T2 次要 68% | 7 | styles.css×7 |
| `#d6d6d6` | 83% | T2 次要 68% | 12 | styles.css×7 storyboardScene3d.css×3 |
| `#d5d5d5` | 82% | T2 次要 68% | 10 | styles.css×9 customPromptLibrary.css×1 |
| `#d4d4d4` | 82% | T2 次要 68% | 6 | styles.css×4 MusicGenerator.css×1 |
| `#d3d3d3` | 81% | T2 次要 68% | 7 | styles.css×6 editAssetChapters.css×1 |
| `#d2d2d2` | 81% | T2 次要 68% | 9 | styles.css×9 |
| `#d1d1d1` | 80% | T2 次要 68% | 7 | styles.css×7 |
| `#d0d0d0` | 80% | T2 次要 68% | 10 | styles.css×8 MusicGenerator.css×1 |
| `#cfcfcf` | 80% | T2 次要 68% | 9 | styles.css×9 |
| `#cecece` | 79% | T2 次要 68% | 1 | styles.css×1 |
| `#cdcdcd` | 79% | T2 次要 68% | 3 | styles.css×3 |
| `#cccccc` | 78% | T2 次要 68% | 17 | styles.css×14 chapterSummary.css×1 |
| `#cbcbcb` | 78% | T2 次要 68% | 11 | styles.css×8 imageEditing.css×1 |
| `#cacaca` | 77% | T2 次要 68% | 13 | styles.css×7 storyboardPlan2d.css×3 |
| `#c9c9c9` | 77% | T2 次要 68% | 4 | styles.css×2 editTimelineSwitcher.css×1 |
| `#c8c8c8` | 77% | T2 次要 68% | 14 | styles.css×13 chapterSummary.css×1 |
| `#c7c7c7` | 76% | T2 次要 68% | 10 | styles.css×10 |
| `#c6c6c6` | 76% | T2 次要 68% | 11 | styles.css×9 MusicGenerator.css×1 |
| `#c5c5c5` | 75% | T2 次要 68% | 3 | styles.css×3 |
| `#c4c4c4` | 75% | T2 次要 68% | 11 | styles.css×10 MusicGenerator.css×1 |
| `#c3c3c3` | 74% | T2 次要 68% | 8 | styles.css×8 |
| `#c2c2c2` | 74% | T2 次要 68% | 16 | styles.css×14 chapterSummary.css×1 |
| `#c1c1c1` | 74% | T2 次要 68% | 3 | styles.css×3 |
| `#c0c0c0` | 73% | T2 次要 68% | 12 | styles.css×12 |
| `#bfbfbf` | 73% | T2 次要 68% | 9 | styles.css×9 |
| `#bebebe` | 72% | T2 次要 68% | 11 | styles.css×10 chatMessageText.css×1 |
| `#bdbdbd` | 72% | T2 次要 68% | 12 | styles.css×11 storyboardPlan2d.css×1 |
| `#bcbcbc` | 71% | T2 次要 68% | 13 | styles.css×8 storyboardPlan2d.css×3 |
| `#bbbbbb` | 71% | T2 次要 68% | 18 | styles.css×15 editCover.css×1 |
| `#bababa` | 71% | T2 次要 68% | 3 | styles.css×2 imageEditing.css×1 |
| `#b9b9b9` | 70% | T2 次要 68% | 9 | styles.css×8 imageEditing.css×1 |
| `#b8b8b8` | 70% | T2 次要 68% | 7 | styles.css×4 editTimelineSwitcher.css×2 |
| `#b7b7b7` | 69% | T2 次要 68% | 12 | styles.css×12 |
| `#b6b6b6` | 69% | T2 次要 68% | 12 | styles.css×12 |
| `#b5b5b5` | 69% | T2 次要 68% | 14 | styles.css×13 imageEditing.css×1 |
| `#b4b4b4` | 68% | T2 次要 68% | 5 | styles.css×4 MusicGenerator.css×1 |
| `#b3b3b3` | 68% | T2 次要 68% | 22 | styles.css×18 chapterSummary.css×2 |
| `#b2b2b2` | 67% | T2 次要 68% | 3 | styles.css×2 chapterSummary.css×1 |
| `#b1b1b1` | 67% | T2 次要 68% | 7 | styles.css×7 |
| `#b1b1b1 !important` | 67% | T2 次要 68% | 1 | styles.css×1 |
| `#b0b0b0` | 66% | T2 次要 68% | 10 | styles.css×9 imageEditing.css×1 |
| `#afafaf` | 66% | T2 次要 68% | 3 | styles.css×3 |
| `#aeaeae` | 66% | T2 次要 68% | 17 | styles.css×11 editAssetChapters.css×3 |
| `#adadad` | 65% | T2 次要 68% | 9 | styles.css×8 editCover.css×1 |
| `#acacac` | 65% | T2 次要 68% | 6 | styles.css×5 imageEditing.css×1 |
| `#ababab` | 64% | T2 次要 68% | 4 | imageEditing.css×2 styles.css×2 |
| `#aaaaaa` | 64% | T2 次要 68% | 18 | styles.css×14 storyboardPlan2d.css×2 |
| `#a9a9a9` | 63% | T2 次要 68% | 9 | styles.css×8 imageEditing.css×1 |
| `#a8a8a8` | 63% | T2 次要 68% | 9 | styles.css×9 |
| `#a7a7a7` | 63% | T2 次要 68% | 18 | styles.css×16 MusicGenerator.css×1 |
| `#a6a6a6` | 62% | T2 次要 68% | 12 | styles.css×6 storyboardPlan2d.css×4 |
| `#a5a5a5` | 62% | T2 次要 68% | 12 | styles.css×9 MusicGenerator.css×1 |
| `#a4a4a4` | 61% | T2 次要 68% | 12 | styles.css×9 editCover.css×1 |
| `#a3a3a3` | 61% | T2 次要 68% | 5 | editAssetChapters.css×2 styles.css×2 |
| `#a2a2a2` | 60% | T2 次要 68% | 13 | editCover.css×5 styles.css×3 |
| `#a1a1a1` | 60% | T2 次要 68% | 16 | styles.css×13 customPromptLibrary.css×1 |
| `#a0a0a0` | 60% | T2 次要 68% | 12 | chapterSummary.css×4 styles.css×3 |
| `#9f9f9f` | 59% | T2 次要 68% | 3 | styles.css×3 |
| `#9e9e9e` | 59% | T2 次要 68% | 6 | styles.css×6 |
| `#9d9d9d` | 58% | T2 次要 68% | 6 | MusicGenerator.css×5 editTimelineSwitcher.css×1 |
| `#9c9c9c` | 58% | T2 次要 68% | 14 | styles.css×13 chapterSummary.css×1 |
| `#9b9b9b` | 57% | T2 次要 68% | 4 | styles.css×3 chapterSummary.css×1 |
| `#9a9a9a` | 57% | T2 次要 68% | 4 | styles.css×4 |
| `#999999` | 57% | T2 次要 68% | 12 | styles.css×12 |
| `#989898` | 56% | T2 次要 68% | 4 | customPromptLibrary.css×1 editTimelineSwitcher.css×1 |
| `#989898 !important` | 56% | T2 次要 68% | 2 | styles.css×2 |
| `#979797` | 56% | T3 弱化 44% | 12 | storyboardScene3d.css×4 storyboardPlan2d.css×3 |
| `#969696` | 55% | T3 弱化 44% | 6 | styles.css×6 |
| `#959595` | 55% | T3 弱化 44% | 3 | styles.css×3 |
| `#949494` | 54% | T3 弱化 44% | 6 | styles.css×6 |
| `#939393` | 54% | T3 弱化 44% | 5 | styles.css×5 |
| `#929292` | 54% | T3 弱化 44% | 9 | styles.css×9 |
| `#919191` | 53% | T3 弱化 44% | 16 | styles.css×15 customPromptLibrary.css×1 |
| `#909090` | 53% | T3 弱化 44% | 7 | styles.css×7 |
| `#8f8f8f` | 52% | T3 弱化 44% | 19 | styles.css×18 imageEditing.css×1 |
| `#8e8e8e` | 52% | T3 弱化 44% | 5 | styles.css×5 |
| `#8c8c8c` | 51% | T3 弱化 44% | 2 | styles.css×2 |
| `#8b8b8b` | 51% | T3 弱化 44% | 3 | styles.css×3 |
| `#8a8a8a` | 50% | T3 弱化 44% | 4 | styles.css×4 |
| `#898989` | 50% | T3 弱化 44% | 1 | imageEditing.css×1 |
| `#888888` | 49% | T3 弱化 44% | 11 | styles.css×11 |
| `#878787` | 49% | T3 弱化 44% | 4 | styles.css×3 imageEditing.css×1 |
| `#868686` | 49% | T3 弱化 44% | 6 | styles.css×6 |
| `#858585` | 48% | T3 弱化 44% | 5 | styles.css×5 |
| `#848484` | 48% | T3 弱化 44% | 2 | styles.css×2 |
| `#838383` | 47% | T3 弱化 44% | 4 | styles.css×4 |
| `#828282` | 47% | T3 弱化 44% | 7 | styles.css×6 imageEditing.css×1 |
| `#818181` | 46% | T3 弱化 44% | 4 | styles.css×4 |
| `#808080` | 46% | T3 弱化 44% | 6 | styles.css×5 storyboardScene3d.css×1 |
| `#7f7f7f` | 46% | T3 弱化 44% | 16 | styles.css×16 |
| `#7d7d7d` | 45% | T3 弱化 44% | 2 | styles.css×2 |
| `#7b7b7b` | 44% | T3 弱化 44% | 1 | styles.css×1 |
| `#7a7a7a` | 43% | T3 弱化 44% | 2 | imageEditing.css×1 styles.css×1 |
| `#797979` | 43% | T3 弱化 44% | 5 | styles.css×3 storyboardPlan2d.css×2 |
| `#787878` | 43% | T3 弱化 44% | 1 | styles.css×1 |
| `#777777` | 42% | T3 弱化 44% | 7 | styles.css×7 |
| `#767676` | 42% | T3 弱化 44% | 6 | styles.css×5 storyboardPlan2d.css×1 |
| `#757575` | 41% | T3 弱化 44% | 4 | styles.css×4 |
| `#747474` | 41% | T3 弱化 44% | 8 | styles.css×8 |
| `#737373` | 40% | T3 弱化 44% | 6 | styles.css×6 |
| `#727272` | 40% | T3 弱化 44% | 5 | styles.css×4 chapterSummary.css×1 |
| `#717171` | 40% | T3 弱化 44% | 5 | styles.css×5 |
| `#6d6d6d` | 38% | T3 弱化 44% | 5 | storyboardPlan2d.css×4 doorOpeningControl.css×1 |
| `#6c6c6c` | 37% | T3 弱化 44% | 1 | styles.css×1 |
| `#6b6b6b` | 37% | T3 弱化 44% | 1 | styles.css×1 |
| `#646464` | 34% | T3 弱化 44% | 1 | storyboardPlan2d.css×1 |
| `#606060` | 32% | T3 弱化 44% | 2 | styles.css×2 |
| `#5f5f5f` | 32% | T3 弱化 44% | 1 | styles.css×1 |
| `#5e5e5e` | 31% | T3 弱化 44% | 2 | styles.css×2 |
| `#5d5d5d` | 31% | T3 弱化 44% | 1 | styles.css×1 |
| `#5b5b5b` | 30% | T3 弱化 44% | 12 | storyboardPlan2d.css×4 storyboardScene3d.css×4 |
| `#5a5a5a` | 30% | T3 弱化 44% | 3 | storyboardPlan2d.css×2 styles.css×1 |
| `#545454` | 27% | T3 弱化 44% | 1 | styles.css×1 |
| `#515151` | 26% | T3 弱化 44% | 1 | styles.css×1 |
| `#505050` | 26% | T3 弱化 44% | 1 | imageEditing.css×1 |
| `#4b4b4b` | 23% | T3 弱化 44% | 1 | styles.css×1 |
| `#494949` | 23% | T3 弱化 44% | 1 | styles.css×1 |
| `#3d3d3d` | 17% | T3 弱化 44% | 4 | storyboardPlan2d.css×2 doorOpeningControl.css×1 |
| `#3c3c3c` | 17% | T3 弱化 44% | 1 | storyboardPlan2d.css×1 |
| `#373737` | 15% | T3 弱化 44% | 3 | imageEditing.css×3 |
| `#2f2f2f` | 11% | T3 弱化 44% | 1 | styles.css×1 |

## 3. `opacity:` 取值映射（130 条声明）

| 现值 | 条数 | 建议归并 | 说明 |
|---|---|---|---|
| `0` | 14 | 保留：hover 显隐动画起点 |  |
| `.35` | 6 | → .45（禁用态统一值） |  |
| `.4` | 8 | → .45（禁用态统一值） |  |
| `.45` | 20 | 保留：作为唯一禁用态透明度 --disabled-opacity |  |
| `.48` | 1 | → .45 |  |
| `.5` | 25 | → .45 |  |
| `.55` | 12 | → .45 |  |
| `.58` | 9 | → .45 |  |
| `.6` | 3 | → .45 |  |
| `.65` | 5 | → 改用 --text-3 颜色、去 opacity |  |
| `.68` | 1 | → 改用 --text-3 颜色、去 opacity |  |
| `.7` | 3 | → 改用 --text-3 颜色、去 opacity |  |
| `.72` | 2 | → 改用 --text-2 颜色、去 opacity |  |
| `.75` | 1 | → 改用 --text-2 颜色、去 opacity |  |
| `.8` | 1 | → 改用 --text-2 颜色、去 opacity |  |
| `.82` | 1 | → 改用 --text-2 颜色、去 opacity |  |
| `.85` | 1 | → 改用 --text-2 颜色、去 opacity |  |
| `1` | 17 | 保留：hover 显隐动画终点 / placeholder 归一 |  |

注：`opacity` 建议只保留两类语义——hover 显隐的 0/1 切换，以及统一的禁用态 `--disabled-opacity: .45`；
其余承载文字层级的 opacity 一律改到颜色档位上，避免 color × opacity 双重叠乘（现有 52 处叠乘，实际透明度被二次压暗）。

## 4. light 主题灰值 → 档位映射（按亮度排序）

| 现值 | 等效透明度(黑基色) | 映射档 | 声明数 |
|---|---|---|---|
| `#1f1f1f` | 88% | T1 主要 100% | 2 |
| `#222222` | 87% | T1 主要 100% | 10 |
| `#232323` | 86% | T1 主要 100% | 1 |
| `#272727` | 85% | T1 主要 100% | 1 |
| `#282828` | 84% | T1 主要 100% | 2 |
| `#292929` | 84% | T2 次要 68% | 7 |
| `#2b2b2b` | 83% | T2 次要 68% | 2 |
| `#2f2f2f` | 82% | T2 次要 68% | 1 |
| `#323232` | 80% | T2 次要 68% | 4 |
| `#333333` | 80% | T2 次要 68% | 17 |
| `#343434` | 80% | T2 次要 68% | 18 |
| `#353535` | 79% | T2 次要 68% | 1 |
| `#373737` | 78% | T2 次要 68% | 2 |
| `#383838` | 78% | T2 次要 68% | 1 |
| `#393939` | 78% | T2 次要 68% | 3 |
| `#3a3a3a` | 77% | T2 次要 68% | 17 |
| `#3b3b3b` | 77% | T2 次要 68% | 4 |
| `#3c3c3c` | 76% | T2 次要 68% | 2 |
| `#3d3d3d` | 76% | T2 次要 68% | 5 |
| `#3f3f3f` | 75% | T2 次要 68% | 9 |
| `#404040` | 75% | T2 次要 68% | 4 |
| `#414141` | 75% | T2 次要 68% | 18 |
| `#424242` | 74% | T2 次要 68% | 7 |
| `#434343` | 74% | T2 次要 68% | 10 |
| `#444444` | 73% | T2 次要 68% | 18 |
| `#454545` | 73% | T2 次要 68% | 2 |
| `#464646` | 73% | T2 次要 68% | 2 |
| `#474747` | 72% | T2 次要 68% | 1 |
| `#494949` | 71% | T2 次要 68% | 2 |
| `#4a4a4a` | 71% | T2 次要 68% | 1 |
| `#4b4b4b` | 71% | T2 次要 68% | 4 |
| `#4d4d4d` | 70% | T2 次要 68% | 2 |
| `#4e4e4e` | 69% | T2 次要 68% | 3 |
| `#4f4f4f` | 69% | T2 次要 68% | 4 |
| `#505050` | 69% | T2 次要 68% | 7 |
| `#515151` | 68% | T2 次要 68% | 8 |
| `#535353` | 67% | T2 次要 68% | 1 |
| `#555555` | 67% | T2 次要 68% | 16 |
| `#575757` | 66% | T2 次要 68% | 1 |
| `#585858` | 65% | T2 次要 68% | 3 |
| `#595959` | 65% | T2 次要 68% | 3 |
| `#5a5a5a` | 65% | T2 次要 68% | 24 |
| `#5b5b5b` | 64% | T2 次要 68% | 6 |
| `#5c5c5c` | 64% | T2 次要 68% | 11 |
| `#5d5d5d` | 64% | T2 次要 68% | 8 |
| `#5e5e5e` | 63% | T2 次要 68% | 2 |
| `#5f5f5f` | 63% | T2 次要 68% | 29 |
| `#606060` | 62% | T2 次要 68% | 9 |
| `#616161` | 62% | T2 次要 68% | 1 |
| `#626262` | 62% | T2 次要 68% | 7 |
| `#636363` | 61% | T2 次要 68% | 9 |
| `#646464` | 61% | T2 次要 68% | 8 |
| `#656565` | 60% | T2 次要 68% | 8 |
| `#666666` | 60% | T2 次要 68% | 22 |
| `#676767` | 60% | T2 次要 68% | 7 |
| `#686868` | 59% | T2 次要 68% | 5 |
| `#696969` | 59% | T2 次要 68% | 4 |
| `#6a6a6a` | 58% | T2 次要 68% | 8 |
| `#6b6b6b` | 58% | T2 次要 68% | 16 |
| `#6c6c6c` | 58% | T2 次要 68% | 12 |
| `#6d6d6d` | 57% | T2 次要 68% | 10 |
| `#6e6e6e` | 57% | T2 次要 68% | 19 |
| `#6f6f6f` | 56% | T2 次要 68% | 1 |
| `#707070` | 56% | T2 次要 68% | 2 |
| `#717171` | 56% | T3 弱化 44% | 7 |
| `#727272` | 55% | T3 弱化 44% | 6 |
| `#737373` | 55% | T3 弱化 44% | 6 |
| `#747474` | 55% | T3 弱化 44% | 2 |
| `#757575` | 54% | T3 弱化 44% | 2 |
| `#767676` | 54% | T3 弱化 44% | 8 |
| `#777777` | 53% | T3 弱化 44% | 8 |
| `#787878` | 53% | T3 弱化 44% | 7 |
| `#797979` | 53% | T3 弱化 44% | 1 |
| `#7a7a7a` | 52% | T3 弱化 44% | 3 |
| `#7b7b7b` | 52% | T3 弱化 44% | 4 |
| `#7c7c7c` | 51% | T3 弱化 44% | 11 |
| `#7d7d7d` | 51% | T3 弱化 44% | 3 |
| `#7e7e7e` | 51% | T3 弱化 44% | 1 |
| `#7f7f7f` | 50% | T3 弱化 44% | 19 |
| `#808080` | 50% | T3 弱化 44% | 10 |
| `#818181` | 49% | T3 弱化 44% | 4 |
| `#828282` | 49% | T3 弱化 44% | 1 |
| `#838383` | 49% | T3 弱化 44% | 2 |
| `#848484` | 48% | T3 弱化 44% | 1 |
| `#858585` | 48% | T3 弱化 44% | 1 |
| `#868686` | 47% | T3 弱化 44% | 13 |
| `#888888` | 47% | T3 弱化 44% | 2 |
| `#8a8a8a` | 46% | T3 弱化 44% | 1 |
| `#8b8b8b` | 45% | T3 弱化 44% | 1 |
| `#8c8c8c` | 45% | T3 弱化 44% | 1 |
| `#909090` | 44% | T3 弱化 44% | 1 |
| `#939393` | 42% | T3 弱化 44% | 1 |
| `#949494` | 42% | T3 弱化 44% | 1 |
| `#999999` | 40% | T3 弱化 44% | 1 |
| `#9c9c9c` | 39% | T3 弱化 44% | 1 |
| `#a0a0a0` | 37% | T3 弱化 44% | 2 |
| `#a2a2a2` | 36% | T3 弱化 44% | 1 |
| `#a5a5a5` | 35% | T3 弱化 44% | 1 |
| `#a7a7a7` | 35% | T3 弱化 44% | 1 |
| `#a9a9a9` | 34% | T3 弱化 44% | 1 |
| `#aaaaaa` | 33% | T3 弱化 44% | 3 |
| `#acacac` | 33% | T3 弱化 44% | 1 |
| `#b4b4b4` | 29% | T3 弱化 44% | 1 |
| `#b8b8b8` | 28% | T3 弱化 44% | 2 |
| `#bbbbbb` | 27% | T3 弱化 44% | 1 |
| `#bdbdbd` | 26% | T3 弱化 44% | 1 |
| `#dcdcdc` | 14% | T3 弱化 44% | 2 |
| `#e2e2e2` | 11% | T3 弱化 44% | 2 |
| `#e8e8e8` | 9% | T3 弱化 44% | 1 |
| `#eeeeee` | 7% | T3 弱化 44% | 6 |
| `#f3f3f3` | 5% | T3 弱化 44% | 1 |
| `#ffffff` | 0% | T3 弱化 44% | 18 |

## 5. 需要单独对待的特例

- **禁用态**：68 条声明混用颜色+opacity，统一为 `--text-3` + `--disabled-opacity: .45`（只取其一，不叠加）。
- **占位符**：27 条声明 17 种颜色（#727272/#777777/#747474 为主），统一 `--text-3`，并保留 `opacity: 1` 归一。
- **CSS 变量文字色**：136 条声明引用变量（--library-bar-strong/--text/workspace-body-color 等），改这些变量定义即可批量收敛。
- **非文字场景**：边框、阴影、遮罩里的 8 位 hex（#00000088 等）不属于文字档位，保持现状。
- **T3 可读性**：在 #2b2b2b 面板上 T3 对比度 4.1:1，若需严格 WCAG AA（4.5:1）可将 T3 提至 46%（等效 #7e7e7e）。

## 6. 媒体浮层前景：`--on-media-*`（例外，不参与三档）

三档 `--text-*` 是「跟随主题反转」的正文色。压在任何图片/视频之上的浮层元素不能跟随反转——
浅色主题把它们翻成黑色后，落在那层**不随主题变化**的深色 scrim 上只有约 1.2:1，等于消失。
因此浮层前景单独一组 token，两主题共用一份浅色值：

```css
:root {
  --on-media-1:      rgb(255 255 255 / .95);  /* 浮层主图标 / 时长文字   对比 ≈ 13:1 */
  --on-media-2:      rgb(255 255 255 / .72);  /* 浮层次级（删除键）      对比 ≈  8:1 */
  --on-media-hover:  rgb(255 255 255 / .22);  /* 浮层按钮 hover 底 */
  --on-media-scrim:  rgba(18, 18, 18, .66);   /* 浮层遮罩（深色主题沿用同值） */
  --on-media-border: rgba(255 255 255 / .22); /* 浮层描边，避免白色卡片上出现「脏灰块」 */
}
```

适用对象：`.card-actions`（项目卡右上四枚按钮）、`.duration`（时长胶囊）、`.preview-button`、`.select-project-button`。

**覆盖优先级注意**：浮层内的图标同时命中 `.icon-button`，而浅色主题有一条
`:root[data-theme="light"] .icon-button { color: var(--text-3) }`（0,3,0），优先级高于基础的
`.card-actions .icon-button`（0,2,0）。因此必须在浅色主题里显式重写浮层作用域（0,4,0），
否则会退回「44% 黑图标 + 深色遮罩」的不可读组合。以后新增浮层按钮也要遵守这一点：
**浮层内的文字/图标绝不引用 `--text-1/2/3`。**
