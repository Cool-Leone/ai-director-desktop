import { type ReactNode } from "react";
import { StoryMindMap } from "./StoryMindMap";
import { type StoryMindMapData } from "./storyMindMapModel";
import "./storyMindMap.css";

export function ThemeIdeaWorkspace({ coreField, guideField, data, title, onChange, disabled }: {
  coreField: ReactNode; guideField: ReactNode; data?: StoryMindMapData; title: string;
  onChange: (data: StoryMindMapData) => void; disabled?: boolean;
}) {
  return <div className="theme-idea-workspace">
    <div className="theme-idea-text-fields">{coreField}{guideField}</div>
    <StoryMindMap data={data} title={title} onChange={onChange} disabled={disabled} />
  </div>;
}
