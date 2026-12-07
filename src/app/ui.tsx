// The viewer's controls, built on the shadcn/ui components in src/components/ui and sized for this screen:
// it is laid out once at 1600 x 900 with 13 px text, so everything is a step smaller than the library's default.
import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

/** A button. Outline unless told otherwise; `variant="default"` is the one filled action of a group. */
export function Btn({ className, variant = 'outline', size = 'sm', ...props }: ComponentProps<typeof Button>) {
  return <Button variant={variant} size={size} className={cn(size === 'sm' && 'h-7 px-2.5 text-[13px]', variant === 'link' && 'h-auto px-0 text-[12px]', className)} {...props} />;
}

/** A labelled checkbox, for the switches in the title bars. */
export function Check({ checked, onChange, title, disabled, className, children }: { checked: boolean; onChange: () => void; title?: string; disabled?: boolean; className?: string; children: ReactNode }) {
  return <label title={title} className={cn('flex cursor-pointer items-center gap-1.5 whitespace-nowrap', disabled && 'cursor-default opacity-60', className)}>
    <Checkbox className="size-3.5 [&_svg]:size-3" checked={checked} disabled={disabled} onCheckedChange={() => onChange()} />{children}
  </label>;
}

/** A labelled switch, for the one setting of a panel. */
export function Toggle({ checked, onChange, title, disabled, children }: { checked: boolean; onChange: () => void; title?: string; disabled?: boolean; children: ReactNode }) {
  return <label title={title} className={cn('flex cursor-pointer items-center gap-2', disabled && 'cursor-default text-muted-foreground')}>
    <Switch size="sm" checked={checked} disabled={disabled} onCheckedChange={() => onChange()} />{children}
  </label>;
}

/**
 * A select. The browser's own list is kept on purpose: the app is scaled to the window as a whole, and a list
 * drawn by the page in a layer of its own would not be scaled with it.
 */
export function Pick({ className, ...props }: ComponentProps<typeof NativeSelect>) {
  return <NativeSelect size="sm" className={cn('[&_select]:!h-7 [&_select]:text-[13px]', className)} {...props} />;
}
