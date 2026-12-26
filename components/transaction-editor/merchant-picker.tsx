"use client"

import { useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { defaultFilter } from "cmdk"
import { Check, ChevronsUpDown, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useComboboxSearch } from "@/hooks/use-combobox-search"

interface MerchantPickerProps {
  names: string[]
  value: string
  onChange: (value: string) => void
}

export function MerchantPicker({ names, value, onChange }: MerchantPickerProps) {
  const picker = useComboboxSearch({ search: value, onSearchChange: onChange })
  return (
    <Popover open={picker.open} onOpenChange={picker.setOpen}>
      <PopoverTrigger asChild>
        <Button
          id="merchant"
          type="button"
          variant="outline"
          role="combobox"
          onKeyDown={picker.onTriggerKeyDown}
          className="w-full justify-between font-normal"
        >
          <span className="w-0 flex-1 truncate text-left" title={value || undefined}>
            {value || "Search merchants…"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Choose merchant"
        onOpenAutoFocus={picker.onOpenAutoFocus}
        className="flex max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) flex-col p-0"
        align="start"
      >
        <MerchantResults
          names={names}
          value={value}
          onChange={onChange}
          inputRef={picker.inputRef}
          onSelect={name => {
            onChange(name)
            picker.setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

const ROW_HEIGHT = 32
const VISIBLE_ROWS = 9
const OVERSCAN = 3

function matchingOptions(names: string[], value: string): (string | null)[] {
  if (!value) return names
  const query = value.toLowerCase()
  const matches = names.filter(name => name.toLowerCase().includes(query))
  if (!matches.length) return [null]
  const ranked: { name: string | null; score: number }[] = matches.map(name => ({
    name, score: defaultFilter(name, value),
  }))
  // Keep the create action distinct from a saved merchant with the same display label.
  if (!matches.some(name => name.toLowerCase() === query)) {
    ranked.unshift({ name: null, score: defaultFilter(`Add "${value}"`, value) })
  }
  return ranked
    .sort((a, b) => b.score - a.score)
    .map(match => match.name)
}

function MerchantResults({ names, value, onChange, inputRef, onSelect }: MerchantPickerProps & {
  inputRef: RefObject<HTMLInputElement | null>
  onSelect: (name: string) => void
}) {
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const options = useMemo(() => matchingOptions(names, value), [names, value])
  const [highlight, setHighlight] = useState(0)
  const [firstVisible, setFirstVisible] = useState(0)
  const active = Math.min(highlight, options.length - 1)
  const first = Math.max(0, Math.min(firstVisible, options.length - VISIBLE_ROWS) - OVERSCAN)
  const end = Math.min(options.length, firstVisible + VISIBLE_ROWS + OVERSCAN + 1)

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || active < 0) return
    if (event.key === "Enter") {
      if (event.metaKey || event.ctrlKey) return
      event.preventDefault()
      onSelect(options[active] ?? value)
      return
    }

    let next: number
    switch (event.key) {
      case "ArrowDown":
        next = event.metaKey ? options.length - 1 : active + 1
        break
      case "ArrowUp":
        next = event.metaKey ? 0 : active - 1
        break
      case "PageDown":
      case "PageUp": {
        const pageRows = Math.max(1, Math.floor(list.current!.clientHeight / ROW_HEIGHT))
        next = event.key === "PageDown" ? active + pageRows : active - pageRows
        break
      }
      case "Home":
        next = 0
        break
      case "End":
        next = options.length - 1
        break
      case "j":
      case "n":
        if (!event.ctrlKey) return
        next = active + 1
        break
      case "k":
      case "p":
        if (!event.ctrlKey) return
        next = active - 1
        break
      default:
        return
    }
    event.preventDefault()
    next = Math.max(0, Math.min(next, options.length - 1))
    setHighlight(next)
    const view = list.current!
    const top = next * ROW_HEIGHT
    if (top < view.scrollTop) view.scrollTop = top
    else if (top + ROW_HEIGHT > view.scrollTop + view.clientHeight) {
      view.scrollTop = top + ROW_HEIGHT - view.clientHeight
    }
    setFirstVisible(Math.floor(view.scrollTop / ROW_HEIGHT))
  }

  function row(index: number) {
    const name = options[index]
    const label = name ?? `Add "${value}"`
    return (
      <div
        key={index}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === active}
        aria-posinset={index + 1}
        aria-setsize={options.length}
        title={label}
        className="absolute inset-x-1 flex cursor-default items-center gap-2 rounded-sm px-2 text-sm select-none aria-selected:bg-accent aria-selected:text-accent-foreground"
        style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
        onPointerMove={event => {
          if (event.pointerType === "mouse") setHighlight(index)
        }}
        onMouseDown={event => event.preventDefault()}
        onClick={() => onSelect(name ?? value)}
      >
        {name !== null && <Check className={`mr-2 size-4 shrink-0 ${name === value ? "" : "invisible"}`} />}
        <span className="truncate">{label}</span>
      </div>
    )
  }

  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b px-3">
        <Search className="size-4 shrink-0 opacity-50" />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="Search merchants"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search merchants…"
          value={value}
          className="placeholder:text-muted-foreground w-full bg-transparent text-sm outline-hidden"
          onKeyDown={navigate}
          onChange={event => {
            setHighlight(0)
            setFirstVisible(0)
            if (list.current) list.current.scrollTop = 0
            onChange(event.target.value)
          }}
        />
      </div>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="Merchants"
        className="overflow-y-auto overscroll-contain"
        style={{ maxHeight: ROW_HEIGHT * VISIBLE_ROWS }}
        // This list lives in a portal outside the dialog's touch-scroll lock.
        onTouchMove={event => event.stopPropagation()}
        onScroll={event => setFirstVisible(Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT))}
      >
        <div className="relative" style={{ height: options.length * ROW_HEIGHT }}>
          {/* Keep the active descendant mounted when the user scrolls it out of view. */}
          {active >= 0 && active < first && row(active)}
          {Array.from({ length: end - first }, (_, offset) => row(first + offset))}
          {active >= end && row(active)}
        </div>
      </div>
      {options.length === 0 && <p role="status" className="py-6 text-center text-sm">No merchant found.</p>}
    </>
  )
}
