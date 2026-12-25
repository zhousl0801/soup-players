import { PLAYER_COLORS } from '../../shared/contracts';

const CLAUDE_SPARK_PATH =
  'M12.65 10 L12.97 3.47 Q12.73 2.4 12 2.4 Q11.27 2.4 11.03 3.47 L11.35 10 Z '
  + 'M13.54 10.57 L17.25 4.38 Q17.54 3.41 16.95 3.08 Q16.35 2.75 15.68 3.51 L12.4 9.94 Z '
  + 'M14.06 11.6 L20.09 8.67 Q20.94 7.91 20.57 7.25 Q20.2 6.59 19.11 6.9 L13.43 10.46 Z '
  + 'M13.98 12.72 L21.57 13.23 Q22.57 13.04 22.59 12.37 Q22.62 11.7 21.64 11.44 L14.02 11.42 Z '
  + 'M13.32 13.63 L18.37 17.3 Q19.4 17.68 19.8 17.07 Q20.2 16.45 19.43 15.67 L14.03 12.54 Z '
  + 'M12.44 14.06 L15.87 20.58 Q16.59 21.36 17.2 21.01 Q17.81 20.66 17.5 19.65 L13.56 13.41 Z '
  + 'M11.28 13.98 L10.73 20.59 Q10.93 21.67 11.66 21.69 Q12.39 21.72 12.67 20.66 L12.58 14.02 Z '
  + 'M10.41 13.38 L6.43 19.52 Q6.12 20.48 6.7 20.83 Q7.27 21.18 7.98 20.44 L11.53 14.05 Z '
  + 'M9.94 12.44 L4.32 15.27 Q3.48 16.05 3.86 16.7 Q4.24 17.35 5.32 17.02 L10.59 13.56 Z '
  + 'M10.01 11.32 L2.51 10.93 Q1.51 11.14 1.5 11.82 Q1.49 12.49 2.48 12.73 L9.99 12.61 Z '
  + 'M10.57 10.46 L5.1 7.06 Q4.04 6.76 3.69 7.39 Q3.34 8.03 4.16 8.76 L9.94 11.6 Z '
  + 'M11.56 9.94 L8.28 3.68 Q7.56 2.9 6.95 3.25 Q6.34 3.6 6.65 4.61 L10.44 10.59 Z';

interface ClaudeMarkProps {
  size?: number;
  color?: string;
  className?: string;
  label?: string;
}

export function ClaudeMark({ size = 24, color = '#D97757', className = '', label = 'Claude' }: ClaudeMarkProps) {
  return (
    <svg
      className={`claude-mark ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role="img"
      aria-label={label}
      fill="none"
    >
      <path d={CLAUDE_SPARK_PATH} fill={color} />
      <circle cx="12" cy="12" r="2.8" fill={color} />
    </svg>
  );
}

interface MemberAvatarProps {
  name: string;
  color: string;
  online?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const AVATAR_ICON_SIZE: Record<'sm' | 'md' | 'lg', number> = {
  sm: 16,
  md: 21,
  lg: 28,
};

export function MemberAvatar({ name, color, online, size = 'md', className = '' }: MemberAvatarProps) {
  const fg = color.startsWith('#') ? color : colorValue(PLAYER_COLORS, color);
  return (
    <span
      className={`member-avatar member-avatar-${size} ${className}`.trim()}
      style={{ backgroundColor: `${fg}1f`, borderColor: `${fg}47` }}
      aria-hidden="true"
    >
      <ClaudeMark size={AVATAR_ICON_SIZE[size]} color={fg} label={name} />
      {typeof online === 'boolean' && (
        <span className={`member-status-dot ${online ? 'online' : 'offline'}`} />
      )}
    </span>
  );
}

export function colorValue(colors: readonly { id: string; value: string }[], id: string): string {
  return colors.find((color) => color.id === id)?.value ?? '#7C8B74';
}
