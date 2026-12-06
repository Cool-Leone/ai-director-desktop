import { activeShotGrouping, generationPromptMap, learningGenerationRows } from "./learningShotGrouping.ts";
import type { LearningReferenceVideo } from "./LearningVideoEditor";
import type { StoryboardShot } from "./storyboardShots";

// Use the same rows, ordering and keys as the assets/shot table, including empty rows.
export function learningStoryboardShots(video: LearningReferenceVideo | undefined, prompts: Record<string, string>): StoryboardShot[] | undefined {
  const rows = learningGenerationRows(video);
  const effective = generationPromptMap(video, prompts);
  if (!activeShotGrouping(video) && !rows.some(row => Object.prototype.hasOwnProperty.call(effective, row.key))) return undefined;
  return rows.map(row => ({ id: `learning-shot:${row.key}`, shotNumber: row.number, prompt: effective[row.key] ?? "" }));
}

export function extractStoryboardText(source: string, preferShotNumbers = false): { shots: Pick<StoryboardShot, "prompt" | "shotNumber">[]; recognized: boolean } {
  const text = source.trim();
  if (!text) return { shots: [], recognized: false };
  // Legacy chapter prompts use 段落; learning prompts use 镜头 (with optional Markdown).
  const allHeadings = [...text.matchAll(/^[ \t]*#{0,6}[ \t]*(?:\*\*)?[【\[]?[ \t]*(段落|镜头|镜号|分镜)[ \t]*[:：]?[ \t]*([0-9０-９]{1,3})(?=[^0-9０-９]|$)/gm)];
  const paragraphHeadings = allHeadings.filter(heading => heading[1] === "段落");
  const shotHeadings = allHeadings.filter(heading => heading[1] !== "段落");
  // Do not mistake numbered descriptions inside a shot/paragraph for new outer rows.
  const preferred = preferShotNumbers ? shotHeadings : paragraphHeadings;
  const headings = preferred.length ? preferred : allHeadings;
  if (!headings.length) return { shots: [{ prompt: text }], recognized: false };
  const preface = text.slice(0, headings[0].index).trim();
  return { recognized: true, shots: headings.map((heading, index) => {
    const segment = text.slice(heading.index, headings[index + 1]?.index ?? text.length).trim();
    const shotNumber = heading[1] === "段落" ? undefined : heading[2].normalize("NFKC").padStart(2, "0");
    return { prompt: preface ? `${preface}\n\n${segment}` : segment, ...(shotNumber ? { shotNumber } : {}) };
  }) };
}
