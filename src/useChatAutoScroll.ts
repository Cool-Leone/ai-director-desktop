import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChatScrollController } from "./chatScroll";

type ChatScrollMessage = { role: "user" | "assistant"; text: string };

export function useChatAutoScroll({ messages, busy, sessionId, enabled }: {
  messages: readonly ChatScrollMessage[];
  busy: boolean;
  sessionId: string | null;
  enabled: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef(new ChatScrollController());
  const previousRef = useRef<{ count: number; busy: boolean; sessionId: string | null } | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const [scrollbarWidth, setScrollbarWidth] = useState(0);

  const updateButton = useCallback(() => {
    const viewport = viewportRef.current;
    setScrollbarWidth(viewport ? viewport.offsetWidth - viewport.clientWidth : 0);
    setShowLatest(Boolean(viewport && !controllerRef.current.following && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1));
  }, []);

  const scrollToLatest = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport) controllerRef.current.scrollToLatest(viewport);
    else controllerRef.current.reset();
    setShowLatest(false);
  }, []);

  const onScroll = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport) controllerRef.current.onScroll(viewport);
    updateButton();
  }, [updateButton]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!enabled || !viewport) return;
    const previous = previousRef.current;
    const sessionChanged = !previous || previous.sessionId !== sessionId;
    if (sessionChanged) controllerRef.current.reset();
    const newReply = !sessionChanged && messages.length > previous.count && messages[messages.length - 1]?.role === "assistant";
    const reply = newReply ? contentRef.current?.children[messages.length - 1] : undefined;
    const replyTop = reply ? reply.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop : undefined;
    const completed = Boolean(previous?.busy && !busy && previous.count === messages.length);
    controllerRef.current.contentChanged(viewport, replyTop, completed && !sessionChanged);
    previousRef.current = { count: messages.length, busy, sessionId };
    updateButton();
  }, [messages, busy, sessionId, enabled, updateButton]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!enabled || !viewport || !content) return;
    const observer = new ResizeObserver(() => {
      controllerRef.current.contentChanged(viewport);
      updateButton();
    });
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [enabled, updateButton]);

  return { viewportRef, contentRef, onScroll, scrollToLatest, showLatest, scrollbarWidth };
}
