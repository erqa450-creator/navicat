import React, { useCallback, useEffect, useRef } from 'react';

interface Props {
  /** 当前尺寸（像素） */
  size: number;
  onChange: (size: number) => void;
  min?: number;
  max?: number;
  /** vertical = 拖拽改变水平宽度；horizontal = 拖拽改变垂直高度 */
  direction?: 'vertical' | 'horizontal';
  /** 是否反向（拖右减小，例如右侧 Inspector） */
  reverse?: boolean;
}

const Splitter: React.FC<Props> = ({
  size,
  onChange,
  min = 120,
  max = 800,
  direction = 'vertical',
  reverse = false
}) => {
  const startRef = useRef<{ pos: number; size: number } | null>(null);

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      startRef.current = {
        pos: direction === 'vertical' ? e.clientX : e.clientY,
        size
      };
      document.body.style.cursor = direction === 'vertical' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
    },
    [direction, size]
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const start = startRef.current;
      if (!start) return;
      const cur = direction === 'vertical' ? e.clientX : e.clientY;
      const delta = (cur - start.pos) * (reverse ? -1 : 1);
      const next = Math.max(min, Math.min(max, start.size + delta));
      onChange(next);
    };
    const onUp = () => {
      startRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [direction, max, min, onChange, reverse]);

  return (
    <div
      className={`splitter splitter-${direction}`}
      onMouseDown={onMouseDown}
    />
  );
};

export default Splitter;
