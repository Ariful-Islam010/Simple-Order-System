import React from 'react';

interface ShoeArtworkProps {
  accentColor: string;
  className?: string;
}

export const ShoeArtwork: React.FC<ShoeArtworkProps> = ({ accentColor, className = '' }) => {
  return (
    <svg
      viewBox="0 0 240 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <ellipse cx="122" cy="102" rx="88" ry="8" fill="#1F1B16" fillOpacity="0.07" />
      <path
        d="M36 74C36 62 47 47 64 46C77 45 87 31 101 25C108 22 115 24 121 31C131 43 145 53 166 57C186 61 205 65 208 77C210 86 201 93 188 94H49C40 94 36 85 36 74Z"
        fill="#FDFBF7"
        stroke="#1F1B16"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <path
        d="M38 82C38 89 44 95 53 95H189C201 95 209 89 208 81C194 84 166 85 123 85C79 85 51 84 38 82Z"
        fill="#EFE9DF"
        stroke="#1F1B16"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M62 46C72 56 84 64 103 66C125 68 144 61 158 55"
        stroke={accentColor}
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <path
        d="M89 35L97 44M100 29L108 39M111 26L118 37"
        stroke="#1F1B16"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M150 77H195" stroke={accentColor} strokeWidth="3" strokeLinecap="round" />
      <circle
        cx="72"
        cy="76"
        r="3.5"
        fill={accentColor}
        fillOpacity="0.22"
        stroke={accentColor}
        strokeWidth="1.6"
      />
    </svg>
  );
};
