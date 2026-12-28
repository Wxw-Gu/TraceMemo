import React from 'react'

interface IconProps {
  className?: string
  size?: number
}

function Svg({
  size = 16,
  className,
  children
}: IconProps & { children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

export function BookMemoryIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20" />
      <path d="M6 9L9 10" />
      <path d="M15 10L18 9" />
    </Svg>
  )
}

export function LockIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Svg>
  )
}

export function SettingsGearIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </Svg>
  )
}

export function SparkleIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M10 3Q10 11 2 12Q10 13 10 21Q11 13 19 12Q11 11 10 3Z" />
      <path d="M19 3v5M16.5 5.5h5" />
    </Svg>
  )
}

export function BotPreviewIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 3v3" />
      <rect x="4" y="7" width="16" height="12" rx="3" />
      <path d="M9 12v2M15 12v2M10 16h4" />
    </Svg>
  )
}

export function ShieldReadOnlyIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 2L20 6v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6l8-4Z" />
      <path d="M9 12l2 2 4-4" />
    </Svg>
  )
}

export function ExternalLocateIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M10 5H5v14h14v-5" />
      <path d="M14 4h6v6" />
      <path d="M19 5l-9 9" />
    </Svg>
  )
}

export function ChevronIcon({
  direction = 'down',
  ...props
}: IconProps & { direction?: 'up' | 'down' | 'right' }): React.ReactElement {
  const path =
    direction === 'up'
      ? 'M6 15l6-6 6 6'
      : direction === 'right'
        ? 'M9 6l6 6-6 6'
        : 'M6 9l6 6 6-6'
  return (
    <Svg {...props}>
      <path d={path} />
    </Svg>
  )
}

export function PlusIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  )
}

export function CheckIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M5 12l5 5L20 7" />
    </Svg>
  )
}

export function ClockIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Svg>
  )
}

export function AlertIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M12 3L2 20h20L12 3Z" />
      <path d="M12 9v5M12 17h.01" />
    </Svg>
  )
}

export function PinIcon(props: IconProps): React.ReactElement {
  return (
    <Svg {...props}>
      <path d="M9 4h6l-1 6 3 3H7l3-3-1-6Z" />
      <path d="M12 13v7" />
    </Svg>
  )
}
