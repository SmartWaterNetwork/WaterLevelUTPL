import React, { useId, useState } from 'react';
import { Minus, Plus } from 'lucide-react';

/** Collapsible block of the station report. Closed content is not mounted. */
export const Section: React.FC<{
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}> = ({ title, defaultOpen = false, children }) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const id = useId();
  const Icon = isOpen ? Minus : Plus;
  return (
    <div className="border-t border-hairline first:border-t-0">
      <h3>
        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          aria-controls={id}
          className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left text-[13px] font-semibold text-accent hover:bg-hover-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
        >
          {title}
          <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>
      </h3>
      <div id={id}>{isOpen && children}</div>
    </div>
  );
};
