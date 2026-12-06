import { useLayoutEffect, useRef, type ReactNode } from "react";

export function StoryboardMediaList({ firstAssetId, label, children }: {
  firstAssetId?: string;
  label: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [firstAssetId]);
  return <div ref={list} className="storyboard-media-list" aria-label={label}>{children}</div>;
}
