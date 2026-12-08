import { useState } from 'react';

type AnimatedBrandTextProps = {
  className?: string;
  text?: string;
  glow?: boolean;
};

export function AnimatedBrandText({
  className = '',
  text = 'UNI-NEXUS',
  glow = true,
}: AnimatedBrandTextProps) {
  const [wave, setWave] = useState(0);

  return (
    <span
      className={'inline-flex items-center ' + className}
      onPointerEnter={() => setWave((previous) => previous + 1)}
    >
      <span key={wave} className="inline-flex items-center">
        {text.split('').map((char, index) => (
          <span
            key={index}
            className={
              'inline-block nexus-brand-font animate-wave-jump' +
              (glow ? ' glow-text-bright-gold' : '')
            }
            style={{ animationDelay: `${index * 150}ms`, whiteSpace: 'pre' }}
          >
            {char}
          </span>
        ))}
      </span>
    </span>
  );
}
