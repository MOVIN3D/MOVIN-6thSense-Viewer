import { Check } from 'lucide-react';
import { useId } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { OFFLINE_MOTION, TracinTake } from '../core/tracin/take';
import { MOTION_COLORS } from './VideoPanels';

function MotionSwatch({ source }: { source: 'online' | 'offline' }) {
  const colors = MOTION_COLORS[source];
  return (
    <span aria-hidden="true" className="flex shrink-0 overflow-hidden rounded-sm">
      {(['left', 'body', 'right'] as const).map((part) => (
        <span key={part} className="h-2.5 w-1.5" style={{ backgroundColor: colors[part] }} />
      ))}
    </span>
  );
}

/**
 * Which motions the take folder holds: its own (worked out while recording) and the one worked over offline.
 * Always there for a TRACIN take (with dashes while the take is being read). Showing the offline motion puts a second 3D view next to the first.
 */
export function MotionPanel({ take, showOffline, onShowOffline }: { take: TracinTake | null; showOffline: boolean; onShowOffline: (v: boolean) => void }) {
  const offlineId = useId();
  const info = take?.offlineInfo;
  const model = [info?.model, info?.version].filter((v) => typeof v === 'string' || typeof v === 'number').join(' ');
  const available = !!take?.offline;
  const missing = <span className="text-muted-foreground">{take ? 'No file' : '–'}</span>;

  return (
    <Card size="sm" className="shrink-0 gap-2">
      <CardHeader><CardTitle><h3>Motion</h3></CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-2">
        {/* one line height for every row: a file name in the monospace font and the words "No file" would otherwise
            make rows of slightly different heights, and the cards below would shift between takes */}
        <dl className="grid grid-cols-[4.75rem_minmax(0,1fr)] items-start gap-x-2 gap-y-1 leading-5">
          <dt className="flex items-center gap-1.5 text-muted-foreground"><MotionSwatch source="online" />Online</dt>
          <dd className="flex items-start gap-1.5">
            {take?.hasMotionFile ? (
              <>
                <Check aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-emerald-400" />
                <span className="wrap-anywhere font-mono">motion.bin.zst</span>
              </>
            ) : missing}
          </dd>
          <dt className="flex items-center gap-1.5 text-muted-foreground"><MotionSwatch source="offline" />Offline</dt>
          <dd className="flex items-start gap-1.5">
            {available ? (
              <>
                <Check aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-emerald-400" />
                <span className="min-w-0 wrap-anywhere">
                  <span className="font-mono">{OFFLINE_MOTION}</span>
                  {model && <span className="block text-muted-foreground">{model}</span>}
                </span>
              </>
            ) : take?.hasOfflineFile ? <span className="text-amber-400" title="See Alerts">File does not fit this take</span> : missing}
          </dd>
        </dl>
        <label
          htmlFor={offlineId}
          className="flex items-center gap-2 border-t border-border/60 pt-2 has-disabled:text-muted-foreground"
          title={available ? 'Puts a second 3D view next to the first and draws both motions on the TRACIN video' : `This take folder has no usable ${OFFLINE_MOTION}`}
        >
          <Checkbox id={offlineId} disabled={!available} checked={available && showOffline} onCheckedChange={(value) => onShowOffline(value === true)} />
          Show offline next to online
        </label>
      </CardContent>
    </Card>
  );
}
