"use client"

import { useMemo } from "react"
import {
  clamp,
  type SankeyBuildResult,
  type SankeyColumn,
  type SankeyDiagram,
  type SankeyDiagramLink,
  type SankeyDiagramNode,
} from "@/lib/cash-flow-graph"

const DIAGRAM_WIDTH = 1400
const NODE_WIDTH = 10
const NODE_PADDING = 24
const TOP_PADDING = 24
const BOTTOM_PADDING = 28

interface LayoutNode extends SankeyDiagramNode {
  x: number
  y: number
  height: number
  color: string
}

interface LayoutLink extends SankeyDiagramLink {
  sourceNode: LayoutNode
  targetNode: LayoutNode
  sourceY: number
  targetY: number
  width: number
  color: string
}

interface SankeyLayout {
  nodes: LayoutNode[]
  links: LayoutLink[]
  scale: number
}

function formatSankeyAmount(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount)
}

function getNodeColor(label: string, index: number): string {
  if (label === "Total Income") return "#f28e2b"
  if (label === "Savings") return "#76b7b2"
  if (label === "Spending & Deductions") return "#e15759"
  if (label === "Taxes") return "#b07aa1"
  if (label === "Insurance") return "#4e79a7"
  if (label === "Existing Cash Used") return "#59a14f"
  if (label === "Direct Investment Deposits") return "#af7aa1"

  const palette = [
    "#4e79a7",
    "#e15759",
    "#76b7b2",
    "#59a14f",
    "#edc949",
    "#af7aa1",
    "#ff9da7",
    "#9c755f",
    "#bab0ac",
    "#f28e2b",
  ]
  return palette[index % palette.length]
}

function buildLayout(diagram: SankeyDiagram, height: number): SankeyLayout {
  const totalDestinationValue = diagram.nodes
    .filter((node) => node.column === "destination")
    .reduce((sum, node) => sum + node.value, 0)
  const destinationCount = diagram.nodes.filter((node) => node.column === "destination").length
  const availableHeight = Math.max(1, height - TOP_PADDING - BOTTOM_PADDING - NODE_PADDING * Math.max(0, destinationCount - 1))
  const scale = totalDestinationValue > 0 ? availableHeight / totalDestinationValue : 0
  const xByColumn: Record<SankeyColumn, number> = {
    source: 24,
    income: 440,
    use: 800,
    destination: DIAGRAM_WIDTH - 34,
  }

  const nodeMap = new Map<string, LayoutNode>()
  const columns: Record<SankeyColumn, LayoutNode[]> = {
    source: [],
    income: [],
    use: [],
    destination: [],
  }

  diagram.nodes.forEach((node, index) => {
    const layoutNode: LayoutNode = {
      ...node,
      x: xByColumn[node.column],
      y: TOP_PADDING,
      height: Math.max(2, node.value * scale),
      color: getNodeColor(node.label, index),
    }
    nodeMap.set(node.id, layoutNode)
    columns[node.column].push(layoutNode)
  })

  const linksWithNodes = diagram.links
    .map((link) => {
      const sourceNode = nodeMap.get(link.source)
      const targetNode = nodeMap.get(link.target)
      if (!sourceNode || !targetNode) return null
      return { ...link, sourceNode, targetNode }
    })
    .filter((link): link is SankeyDiagramLink & { sourceNode: LayoutNode; targetNode: LayoutNode } => link != null)

  const useRankById = new Map(
    [...columns.use]
      .sort((a, b) => {
        if (b.sortValue !== a.sortValue) return b.sortValue - a.sortValue
        return a.label.localeCompare(b.label)
      })
      .map((node, index) => [node.id, index])
  )
  const destinationParentRank = (node: LayoutNode) => {
    const incomingRanks = linksWithNodes
      .filter((link) => link.target === node.id && link.sourceNode.column === "use")
      .map((link) => useRankById.get(link.source))
      .filter((rank): rank is number => rank != null)

    if (incomingRanks.length === 0) return Number.MAX_SAFE_INTEGER
    return Math.min(...incomingRanks)
  }
  const sortedDestinationNodes = columns.destination.sort((a, b) => {
    const parentRank = destinationParentRank(a) - destinationParentRank(b)
    if (parentRank !== 0) return parentRank
    if (b.sortValue !== a.sortValue) return b.sortValue - a.sortValue
    return a.label.localeCompare(b.label)
  })
  let destinationY = TOP_PADDING
  sortedDestinationNodes.forEach((node) => {
    node.y = destinationY
    destinationY += node.height + NODE_PADDING
  })

  const centerForTargets = (node: LayoutNode) => {
    const outgoing = linksWithNodes.filter((link) => link.source === node.id)
    const total = outgoing.reduce((sum, link) => sum + link.amount, 0)
    if (total <= 0) return height / 2

    return outgoing.reduce((sum, link) => {
      return sum + (link.targetNode.y + link.targetNode.height / 2) * link.amount
    }, 0) / total
  }

  columns.use
    .sort((a, b) => centerForTargets(a) - centerForTargets(b))
    .forEach((node) => {
      node.y = clamp(centerForTargets(node) - node.height / 2, TOP_PADDING, height - BOTTOM_PADDING - node.height)
    })

  const useNodes = [...columns.use].sort((a, b) => a.y - b.y)
  for (let index = 1; index < useNodes.length; index += 1) {
    const previous = useNodes[index - 1]
    const current = useNodes[index]
    if (current.y < previous.y + previous.height + NODE_PADDING) {
      current.y = previous.y + previous.height + NODE_PADDING
    }
  }
  for (let index = useNodes.length - 2; index >= 0; index -= 1) {
    const current = useNodes[index]
    const next = useNodes[index + 1]
    if (next.y + next.height > height - BOTTOM_PADDING) {
      next.y = height - BOTTOM_PADDING - next.height
    }
    if (current.y + current.height + NODE_PADDING > next.y) {
      current.y = next.y - NODE_PADDING - current.height
    }
  }

  columns.income.forEach((node) => {
    node.y = clamp(centerForTargets(node) - node.height / 2, TOP_PADDING, height - BOTTOM_PADDING - node.height)
  })

  const sourceNodes = columns.source.sort((a, b) => {
    if (b.sortValue !== a.sortValue) return b.sortValue - a.sortValue
    return a.label.localeCompare(b.label)
  })
  let sourceY = TOP_PADDING
  sourceNodes.forEach((node) => {
    node.y = sourceY
    sourceY += node.height + NODE_PADDING
  })

  const sourceOffsets = new Map<string, number>()
  const targetOffsets = new Map<string, number>()
  const sortedLinks = [...linksWithNodes].sort((a, b) => {
    const sourceRank = a.sourceNode.y - b.sourceNode.y || a.sourceNode.x - b.sourceNode.x
    if (sourceRank !== 0) return sourceRank
    return a.targetNode.y - b.targetNode.y || b.amount - a.amount
  })

  const layoutLinks = sortedLinks.map((link) => {
    const width = Math.max(1, link.amount * scale)
    const sourceOffset = sourceOffsets.get(link.source) || 0
    const targetOffset = targetOffsets.get(link.target) || 0
    sourceOffsets.set(link.source, sourceOffset + link.amount * scale)
    targetOffsets.set(link.target, targetOffset + link.amount * scale)

    return {
      ...link,
      sourceY: link.sourceNode.y + sourceOffset + width / 2,
      targetY: link.targetNode.y + targetOffset + width / 2,
      width,
      color: link.targetNode.color,
    }
  })

  return {
    nodes: Array.from(nodeMap.values()),
    links: layoutLinks.sort((a, b) => a.width - b.width),
    scale,
  }
}

interface MermaidSankeyProps {
  buildResult: SankeyBuildResult
  className?: string
}

export function MermaidSankey({ buildResult: sankeyData, className }: MermaidSankeyProps) {
  const layout = useMemo(
    () => buildLayout(sankeyData.diagram, sankeyData.dynamicHeight),
    [sankeyData.diagram, sankeyData.dynamicHeight]
  )

  if (sankeyData.diagram.links.length === 0) {
    return (
      <div className={className}>
        <p className="text-muted-foreground text-sm p-4">No transaction data to display.</p>
      </div>
    )
  }

  return (
    <div
      className={className}
      style={{ minHeight: `${sankeyData.dynamicHeight}px`, width: "100%" }}
    >
      <svg
        role="img"
        aria-label="Cash flow Sankey diagram"
        viewBox={`0 0 ${DIAGRAM_WIDTH} ${sankeyData.dynamicHeight}`}
        preserveAspectRatio="xMidYMid meet"
        className="h-full min-h-full w-full overflow-visible"
      >
        <g fill="none">
          {layout.links.map((link) => {
            const sourceX = link.sourceNode.x + NODE_WIDTH
            const targetX = link.targetNode.x
            const curveX = sourceX + (targetX - sourceX) * 0.55
            const path = `M${sourceX},${link.sourceY} C${curveX},${link.sourceY} ${curveX},${link.targetY} ${targetX},${link.targetY}`
            return (
              <path
                key={`${link.source}-${link.target}-${link.amount}`}
                d={path}
                stroke={link.color}
                strokeWidth={link.width}
                strokeOpacity={0.42}
                className="mix-blend-multiply"
              />
            )
          })}
        </g>
        <g>
          {layout.nodes.map((node) => {
            const isRightSide = node.column === "destination"
            const labelX = isRightSide ? node.x - 8 : node.x + NODE_WIDTH + 8
            const anchor = isRightSide ? "end" : "start"
            return (
              <g key={node.id}>
                <rect
                  x={node.x}
                  y={node.y}
                  width={NODE_WIDTH}
                  height={node.height}
                  fill={node.color}
                />
                <text
                  x={labelX}
                  y={node.y + node.height / 2}
                  textAnchor={anchor}
                  dominantBaseline="middle"
                  paintOrder="stroke"
                  stroke="hsl(var(--background))"
                  strokeWidth={5}
                  className="fill-foreground text-[14px]"
                >
                  {node.label} {formatSankeyAmount(node.value)}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
}
