import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { cn } from "@nakama/ui/utils";
import { ArrowDown01Icon, SmartPhone01Icon, Tick02Icon } from "hugeicons-react";

export type SimulatorDevice = {
  id: string;
  name: string;
  runtime: string;
  state: string;
};

/** What picks an iPhone: the toolbar chip and the empty state share it. */
export type SimulatorPicker = {
  connected: boolean;
  connecting: boolean;
  inventory: SimulatorDevice[];
  onPick: (id: string) => void;
  selected: string;
};

export function SimulatorDeviceItems({
  inventory,
  onPick,
  selected,
}: Pick<SimulatorPicker, "inventory" | "onPick" | "selected">) {
  return inventory.map((item) => (
    <DropdownMenuItem key={item.id} onClick={() => onPick(item.id)}>
      <span className="flex-1 truncate">{item.name}</span>
      <span className="text-muted-foreground text-xs">{item.runtime}</span>
      <Tick02Icon
        aria-hidden
        className={cn(
          "size-4",
          item.id === selected ? "opacity-100" : "opacity-0"
        )}
      />
    </DropdownMenuItem>
  ));
}

/** Before video plays: an empty phone with the iPhone's name and Attach. */
export function SimulatorEmptyState({
  connected,
  connecting,
  inventory,
  onPick,
  selected,
  status,
}: SimulatorPicker & { status: string }) {
  const device = inventory.find((item) => item.id === selected);
  const first = device ?? inventory[0];

  return (
    <div className="relative min-h-0 w-full flex-1">
      <div className="absolute inset-6 m-auto box-border flex aspect-[402/874] h-[calc(100%-3rem)] max-w-[calc(100%-3rem)] flex-col items-center rounded-[3rem] border-[10px] border-neutral-900 bg-background p-6 shadow-lg">
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <span className="flex size-14 items-center justify-center rounded-2xl bg-neutral-900 text-white">
            <SmartPhone01Icon aria-hidden className="size-6" />
          </span>
          <p className="font-semibold text-xl">
            {device?.name ?? "Choose an iPhone"}
          </p>
          <p className="text-muted-foreground text-sm">{status}</p>
        </div>
        <div className="flex w-full max-w-64 rounded-full bg-neutral-900 text-white">
          <Button
            className="flex-1 rounded-l-full rounded-r-none bg-transparent text-white hover:bg-white/10"
            disabled={!first || connected || connecting}
            onClick={() => first && onPick(first.id)}
            size="sm"
          >
            {connecting ? "Attaching" : "Attach simulator"}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label="Choose an iPhone"
                  className="rounded-l-none rounded-r-full border-white/20 border-l bg-transparent text-white hover:bg-white/10"
                  disabled={connecting || inventory.length === 0}
                  size="icon-sm"
                >
                  <ArrowDown01Icon aria-hidden className="size-4" />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="min-w-64">
              <SimulatorDeviceItems
                inventory={inventory}
                onPick={onPick}
                selected={selected}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );
}
