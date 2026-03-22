import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import EditPersonModal from './components/EditPersonModal'
import { applyRelationshipReorder } from './utils/relationshipOrder'

const STORAGE_KEY = 'family-tree-db-v1'

const EMPTY_DB = {
  people: [],
  parentChild: [],
  spouses: [],
}

const MIN_ZOOM = 0.5
const MAX_ZOOM = 2.2
const ZOOM_STEP = 0.1

function createId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID()
  }

  return `person-${Date.now()}-${Math.floor(Math.random() * 10000)}`
}

function normalizeDb(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return EMPTY_DB
  }

  return {
    people: Array.isArray(parsed.people) ? parsed.people : [],
    parentChild: Array.isArray(parsed.parentChild) ? parsed.parentChild : [],
    spouses: Array.isArray(parsed.spouses) ? parsed.spouses : [],
  }
}

function loadDb() {
  if (typeof window === 'undefined') {
    return EMPTY_DB
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)

    if (!raw) {
      return EMPTY_DB
    }

    return normalizeDb(JSON.parse(raw))
  } catch {
    return EMPTY_DB
  }
}

function byName(a, b) {
  return a.name.localeCompare(b.name)
}

function createsParentChildCycle(links, newParentId, newChildId) {
  const visited = new Set()
  const stack = [newChildId]

  while (stack.length > 0) {
    const currentId = stack.pop()

    if (currentId === newParentId) {
      return true
    }

    if (visited.has(currentId)) {
      continue
    }

    visited.add(currentId)

    for (const link of links) {
      if (link.parentId === currentId && !visited.has(link.childId)) {
        stack.push(link.childId)
      }
    }
  }

  return false
}

function truncateLabel(value, maxLength = 18) {
  if (value.length <= maxLength) {
    return value
  }

  return `${value.slice(0, Math.max(0, maxLength - 3))}...`
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function buildGraphLinks(nodes, db) {
  const positions = new Map(
    nodes.map((node) => [
      node.id,
      {
        centerX: node.centerX,
        centerY: node.centerY,
        top: node.y,
        bottom: node.y + node.height,
        left: node.x,
        right: node.x + node.width,
      },
    ]),
  )

  const spousePairKeys = new Set(
    db.spouses.map((link) => [link.a, link.b].sort().join('::')),
  )
  const parentsByChild = new Map()

  for (const link of db.parentChild) {
    if (!positions.has(link.parentId) || !positions.has(link.childId)) {
      continue
    }

    if (!parentsByChild.has(link.childId)) {
      parentsByChild.set(link.childId, [])
    }

    parentsByChild.get(link.childId).push(link.parentId)
  }

  const collapsedParentChildKeys = new Set()
  const collapsedParentChildLinks = []

  for (const [childId, parentIds] of parentsByChild.entries()) {
    if (parentIds.length !== 2) {
      continue
    }

    const [firstParentId, secondParentId] = parentIds
    const spouseKey = [firstParentId, secondParentId].sort().join('::')

    if (!spousePairKeys.has(spouseKey)) {
      continue
    }

    const firstParent = positions.get(firstParentId)
    const secondParent = positions.get(secondParentId)
    const child = positions.get(childId)

    if (!firstParent || !secondParent || !child) {
      continue
    }

    const leftParent =
      firstParent.centerX <= secondParent.centerX ? firstParent : secondParent
    const rightParent = leftParent === firstParent ? secondParent : firstParent
    const partnerBottom = Math.max(leftParent.bottom, rightParent.bottom)
    const partnerMidX = (leftParent.centerX + rightParent.centerX) / 2

    collapsedParentChildLinks.push({
      id: `parent-child-collapsed-${firstParentId}-${secondParentId}-${childId}`,
      type: 'collapsed',
      leftX: leftParent.centerX,
      rightX: rightParent.centerX,
      startY: partnerBottom,
      startX: partnerMidX,
      endX: child.centerX,
      endY: child.top,
    })

    collapsedParentChildKeys.add(`${firstParentId}->${childId}`)
    collapsedParentChildKeys.add(`${secondParentId}->${childId}`)
  }

  const directParentChildLinks = db.parentChild
    .map((link, index) => {
      if (collapsedParentChildKeys.has(`${link.parentId}->${link.childId}`)) {
        return null
      }

      const source = positions.get(link.parentId)
      const target = positions.get(link.childId)

      if (!source || !target) {
        return null
      }

      return {
        id: `parent-child-${index}-${link.parentId}-${link.childId}`,
        type: 'direct',
        startX: source.centerX,
        startY: source.bottom,
        endX: target.centerX,
        endY: target.top,
      }
    })
    .filter(Boolean)

  const spouseLinks = db.spouses
    .map((link, index) => {
      const first = positions.get(link.a)
      const second = positions.get(link.b)

      if (!first || !second) {
        return null
      }

      return {
        id: `spouse-${index}-${link.a}-${link.b}`,
        startX: first.centerX,
        startY: first.centerY,
        endX: second.centerX,
        endY: second.centerY,
      }
    })
    .filter(Boolean)

  return {
    parentChildLinks: [...collapsedParentChildLinks, ...directParentChildLinks],
    spouseLinks,
  }
}

function App() {
  const [db, setDb] = useState(loadDb)
  const [personName, setPersonName] = useState('')
  const [parentId, setParentId] = useState('')
  const [childId, setChildId] = useState('')
  const [partnerAId, setPartnerAId] = useState('')
  const [partnerBId, setPartnerBId] = useState('')
  const [status, setStatus] = useState({ type: 'info', message: 'Ready' })
  const [editingPersonId, setEditingPersonId] = useState('')
  const [graphMode, setGraphMode] = useState('view')
  const [pendingLinkSourceId, setPendingLinkSourceId] = useState('')
  const [hoveredNodeId, setHoveredNodeId] = useState('')
  const [hoveredNodeAction, setHoveredNodeAction] = useState('')
  const [manualNodePositions, setManualNodePositions] = useState({})
  const [isNodeDragging, setIsNodeDragging] = useState(false)
  const [quickAddModal, setQuickAddModal] = useState(null)
  const [zoom, setZoom] = useState(1)
  const personNameInputRef = useRef(null)
  const graphCanvasRef = useRef(null)
  const nodeDragRef = useRef(null)
  const graphScrollRef = useRef(null)

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db))
  }, [db])

  const sortedPeople = useMemo(() => [...db.people].sort(byName), [db.people])

  const personById = useMemo(() => {
    return new Map(db.people.map((person) => [person.id, person]))
  }, [db.people])

  const editingPerson = editingPersonId ? personById.get(editingPersonId) : null

  const relationshipView = useMemo(() => {
    return sortedPeople.map((person) => {
      const parents = db.parentChild
        .filter((link) => link.childId === person.id)
        .map((link) => personById.get(link.parentId)?.name)
        .filter(Boolean)

      const children = db.parentChild
        .filter((link) => link.parentId === person.id)
        .map((link) => personById.get(link.childId)?.name)
        .filter(Boolean)

      const spouses = db.spouses
        .filter((link) => link.a === person.id || link.b === person.id)
        .map((link) => {
          const spouseId = link.a === person.id ? link.b : link.a
          return personById.get(spouseId)?.name
        })
        .filter(Boolean)

      return {
        ...person,
        parents,
        children,
        spouses,
      }
    })
  }, [db.parentChild, db.spouses, personById, sortedPeople])

  const graphLayout = useMemo(() => {
    const nodeWidth = 150
    const nodeHeight = 58
    const columnGap = 54
    const rowGap = 88
    const padding = 30

    if (sortedPeople.length === 0) {
      return {
        width: 760,
        height: 240,
        nodes: [],
        parentChildLinks: [],
        spouseLinks: [],
      }
    }

    const levels = new Map(sortedPeople.map((person) => [person.id, 0]))
    const validIds = new Set(sortedPeople.map((person) => person.id))

    for (let i = 0; i < sortedPeople.length; i += 1) {
      let changed = false

      for (const link of db.parentChild) {
        if (!validIds.has(link.parentId) || !validIds.has(link.childId)) {
          continue
        }

        const parentLevel = levels.get(link.parentId) ?? 0
        const childLevel = levels.get(link.childId) ?? 0
        const nextLevel = parentLevel + 1

        if (nextLevel > childLevel) {
          levels.set(link.childId, nextLevel)
          changed = true
        }
      }

      if (!changed) {
        break
      }
    }

    const buckets = new Map()

    for (const person of sortedPeople) {
      const level = levels.get(person.id) ?? 0

      if (!buckets.has(level)) {
        buckets.set(level, [])
      }

      buckets.get(level).push(person)
    }

    const orderedLevels = [...buckets.keys()].sort((a, b) => a - b)

    let maxColumnCount = 1

    for (const level of orderedLevels) {
      const peopleAtLevel = buckets.get(level).sort(byName)
      maxColumnCount = Math.max(maxColumnCount, peopleAtLevel.length)
    }

    const width =
      padding * 2 +
      maxColumnCount * nodeWidth +
      Math.max(0, maxColumnCount - 1) * columnGap
    const height =
      padding * 2 +
      orderedLevels.length * nodeHeight +
      Math.max(0, orderedLevels.length - 1) * rowGap

    const positions = new Map()
    const nodes = []

    orderedLevels.forEach((level, rowIndex) => {
      const peopleAtLevel = buckets.get(level)
      const groupWidth =
        peopleAtLevel.length * nodeWidth +
        Math.max(0, peopleAtLevel.length - 1) * columnGap
      const startX = padding + (width - padding * 2 - groupWidth) / 2
      const y = padding + rowIndex * (nodeHeight + rowGap)

      peopleAtLevel.forEach((person, columnIndex) => {
        const x = startX + columnIndex * (nodeWidth + columnGap)
        const centerX = x + nodeWidth / 2
        const centerY = y + nodeHeight / 2

        nodes.push({
          id: person.id,
          name: person.name,
          label: truncateLabel(person.name),
          x,
          y,
          width: nodeWidth,
          height: nodeHeight,
          centerX,
          centerY,
        })

        positions.set(person.id, {
          centerX,
          centerY,
          rowIndex,
          top: y,
          bottom: y + nodeHeight,
          left: x,
          right: x + nodeWidth,
        })
      })
    })

    const spousePairKeys = new Set(
      db.spouses.map((link) => [link.a, link.b].sort().join('::')),
    )
    const parentsByChild = new Map()

    for (const link of db.parentChild) {
      if (!positions.has(link.parentId) || !positions.has(link.childId)) {
        continue
      }

      if (!parentsByChild.has(link.childId)) {
        parentsByChild.set(link.childId, [])
      }

      parentsByChild.get(link.childId).push(link.parentId)
    }

    const collapsedParentChildKeys = new Set()
    const collapsedParentChildLinks = []

    for (const [childId, parentIds] of parentsByChild.entries()) {
      if (parentIds.length !== 2) {
        continue
      }

      const [firstParentId, secondParentId] = parentIds
      const spouseKey = [firstParentId, secondParentId].sort().join('::')

      if (!spousePairKeys.has(spouseKey)) {
        continue
      }

      const firstParent = positions.get(firstParentId)
      const secondParent = positions.get(secondParentId)
      const child = positions.get(childId)

      if (!firstParent || !secondParent || !child) {
        continue
      }

      const leftParent =
        firstParent.centerX <= secondParent.centerX ? firstParent : secondParent
      const rightParent = leftParent === firstParent ? secondParent : firstParent
      const partnerBottom = Math.max(leftParent.bottom, rightParent.bottom)
      const partnerMidX = (leftParent.centerX + rightParent.centerX) / 2
      const midpointY = partnerBottom + (child.top - partnerBottom) / 2
      const controlOffset = Math.max(24, Math.abs(midpointY - partnerBottom))

      collapsedParentChildLinks.push({
        id: `parent-child-collapsed-${firstParentId}-${secondParentId}-${childId}`,
        path: `M ${leftParent.centerX} ${partnerBottom} L ${rightParent.centerX} ${partnerBottom} M ${partnerMidX} ${partnerBottom} C ${partnerMidX} ${partnerBottom + controlOffset}, ${child.centerX} ${child.top - controlOffset}, ${child.centerX} ${child.top}`,
      })

      collapsedParentChildKeys.add(`${firstParentId}->${childId}`)
      collapsedParentChildKeys.add(`${secondParentId}->${childId}`)
    }

    const directParentChildLinks = db.parentChild
      .map((link, index) => {
        if (collapsedParentChildKeys.has(`${link.parentId}->${link.childId}`)) {
          return null
        }

        const source = positions.get(link.parentId)
        const target = positions.get(link.childId)

        if (!source || !target) {
          return null
        }

        const midpointY = source.bottom + (target.top - source.bottom) / 2
        const controlOffset = Math.max(24, Math.abs(midpointY - source.bottom))

        return {
          id: `parent-child-${index}-${link.parentId}-${link.childId}`,
          path: `M ${source.centerX} ${source.bottom} C ${source.centerX} ${source.bottom + controlOffset}, ${target.centerX} ${target.top - controlOffset}, ${target.centerX} ${target.top}`,
        }
      })
      .filter(Boolean)

    const parentChildLinks = [...collapsedParentChildLinks, ...directParentChildLinks]

    const spouseLinks = db.spouses
      .map((link, index) => {
        const first = positions.get(link.a)
        const second = positions.get(link.b)

        if (!first || !second) {
          return null
        }

        const sameRow = first.rowIndex === second.rowIndex

        if (sameRow) {
          const fromLeft = first.centerX < second.centerX ? first : second
          const fromRight = fromLeft === first ? second : first

          return {
            id: `spouse-${index}-${link.a}-${link.b}`,
            path: `M ${fromLeft.right} ${fromLeft.centerY} L ${fromRight.left} ${fromRight.centerY}`,
          }
        }

        return {
          id: `spouse-${index}-${link.a}-${link.b}`,
          path: `M ${first.centerX} ${first.centerY} L ${second.centerX} ${second.centerY}`,
        }
      })
      .filter(Boolean)

    return {
      width,
      height,
      nodes,
      parentChildLinks,
      spouseLinks,
    }
  }, [db.parentChild, db.spouses, sortedPeople])

  useEffect(() => {
    const validIds = new Set(graphLayout.nodes.map((node) => node.id))

    setManualNodePositions((current) => {
      let changed = false
      const next = {}

      for (const [personId, position] of Object.entries(current)) {
        if (!validIds.has(personId)) {
          changed = true
          continue
        }

        next[personId] = position
      }

      return changed ? next : current
    })
  }, [graphLayout.nodes])

  const graphNodes = useMemo(() => {
    return graphLayout.nodes.map((node) => {
      const custom = manualNodePositions[node.id]
      const x = custom ? custom.x : node.x
      const y = custom ? custom.y : node.y

      return {
        ...node,
        x,
        y,
        centerX: x + node.width / 2,
        centerY: y + node.height / 2,
      }
    })
  }, [graphLayout.nodes, manualNodePositions])

  const graphLinks = useMemo(() => {
    return buildGraphLinks(graphNodes, db)
  }, [db.parentChild, db.spouses, graphNodes])

  const editableRelationships = useMemo(() => {
    if (!editingPerson) {
      return []
    }

    const links = []

    for (const link of db.parentChild) {
      if (link.parentId === editingPerson.id) {
        const childName = personById.get(link.childId)?.name

        if (childName) {
          links.push({
            key: `pc-${link.parentId}-${link.childId}-as-parent`,
            label: `Parent of ${childName}`,
            type: 'parentChild',
            parentId: link.parentId,
            childId: link.childId,
            orderKey: `child:${link.childId}`,
          })
        }
      }

      if (link.childId === editingPerson.id) {
        const parentName = personById.get(link.parentId)?.name

        if (parentName) {
          links.push({
            key: `pc-${link.parentId}-${link.childId}-as-child`,
            label: `Child of ${parentName}`,
            type: 'parentChild',
            parentId: link.parentId,
            childId: link.childId,
          })
        }
      }
    }

    for (const link of db.spouses) {
      if (link.a !== editingPerson.id && link.b !== editingPerson.id) {
        continue
      }

      const partnerId = link.a === editingPerson.id ? link.b : link.a
      const partnerName = personById.get(partnerId)?.name

      if (partnerName) {
        links.push({
          key: `spouse-${link.a}-${link.b}`,
          label: `Spouse of ${partnerName}`,
          type: 'spouse',
          a: link.a,
          b: link.b,
          orderKey: `spouse:${partnerId}`,
        })
      }
    }

    return links
  }, [db.parentChild, db.spouses, editingPerson, personById])

  const clampZoom = (value) => {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
  }

  const setGraphZoom = (nextZoom) => {
    setZoom(clampZoom(Number(nextZoom.toFixed(2))))
  }

  const changeGraphZoom = (delta) => {
    setZoom((currentZoom) => clampZoom(Number((currentZoom + delta).toFixed(2))))
  }

  const addPerson = (event) => {
    event.preventDefault()

    const name = personName.trim()

    if (!name) {
      setStatus({ type: 'error', message: 'Please enter a person name.' })
      return
    }

    const nextPerson = {
      id: createId(),
      name,
      createdAt: new Date().toISOString(),
    }

    setDb((prev) => ({
      ...prev,
      people: [...prev.people, nextPerson],
    }))

    setPersonName('')
    setStatus({ type: 'success', message: `${name} added.` })
  }

  const addPersonRecord = (name) => {
    const normalizedName = name.trim()

    if (!normalizedName) {
      return null
    }

    return {
      id: createId(),
      name: normalizedName,
      createdAt: new Date().toISOString(),
    }
  }

  const createParentChildLink = (nextParentId, nextChildId) => {
    if (!nextParentId || !nextChildId) {
      setStatus({ type: 'error', message: 'Choose both parent and child.' })
      return false
    }

    if (nextParentId === nextChildId) {
      setStatus({ type: 'error', message: 'Parent and child must be different people.' })
      return false
    }

    const parent = personById.get(nextParentId)
    const child = personById.get(nextChildId)

    if (!parent || !child) {
      setStatus({ type: 'error', message: 'Selected people were not found.' })
      return false
    }

    const exists = db.parentChild.some(
      (link) => link.parentId === nextParentId && link.childId === nextChildId,
    )

    if (exists) {
      setStatus({
        type: 'error',
        message: `${parent.name} is already linked as parent of ${child.name}.`,
      })
      return false
    }

    if (createsParentChildCycle(db.parentChild, nextParentId, nextChildId)) {
      setStatus({
        type: 'error',
        message: `${parent.name} cannot be linked as parent of ${child.name} because that creates a parent-child loop.`,
      })
      return false
    }

    const spouseConflict = db.spouses.some(
      (link) =>
        (link.a === nextParentId && link.b === nextChildId) ||
        (link.a === nextChildId && link.b === nextParentId),
    )

    if (spouseConflict) {
      setStatus({
        type: 'error',
        message: `${parent.name} and ${child.name} cannot be both spouse and parent-child.`,
      })
      return false
    }

    const parentIdsForChild = new Set(
      db.parentChild
        .filter((link) => link.childId === nextChildId)
        .map((link) => link.parentId),
    )

    if (parentIdsForChild.size >= 2) {
      setStatus({
        type: 'error',
        message: `${child.name} already has two parents.`,
      })
      return false
    }

    setDb((prev) => ({
      ...prev,
      parentChild: [...prev.parentChild, { parentId: nextParentId, childId: nextChildId }],
    }))

    setStatus({
      type: 'success',
      message: `Linked ${parent.name} as parent of ${child.name}.`,
    })

    return true
  }

  const createSpouseLink = (nextPartnerAId, nextPartnerBId) => {
    if (!nextPartnerAId || !nextPartnerBId) {
      setStatus({ type: 'error', message: 'Choose both partners.' })
      return false
    }

    if (nextPartnerAId === nextPartnerBId) {
      setStatus({ type: 'error', message: 'Partners must be different people.' })
      return false
    }

    const first = personById.get(nextPartnerAId)
    const second = personById.get(nextPartnerBId)

    if (!first || !second) {
      setStatus({ type: 'error', message: 'Selected people were not found.' })
      return false
    }

    const [a, b] = [nextPartnerAId, nextPartnerBId].sort()
    const exists = db.spouses.some((link) => link.a === a && link.b === b)

    if (exists) {
      setStatus({
        type: 'error',
        message: `${first.name} and ${second.name} are already linked as spouses.`,
      })
      return false
    }

    const parentChildConflict = db.parentChild.some(
      (link) =>
        (link.parentId === nextPartnerAId && link.childId === nextPartnerBId) ||
        (link.parentId === nextPartnerBId && link.childId === nextPartnerAId),
    )

    if (parentChildConflict) {
      setStatus({
        type: 'error',
        message: `${first.name} and ${second.name} cannot be spouses because they are linked as parent-child.`,
      })
      return false
    }

    setDb((prev) => ({
      ...prev,
      spouses: [...prev.spouses, { a, b }],
    }))

    setStatus({
      type: 'success',
      message: `Linked ${first.name} and ${second.name} as spouses.`,
    })

    return true
  }

  const addParentChild = (event) => {
    event.preventDefault()
    createParentChildLink(parentId, childId)
  }

  const addSpouse = (event) => {
    event.preventDefault()
    createSpouseLink(partnerAId, partnerBId)
  }

  const setGraphInteractionMode = (nextMode) => {
    setPendingLinkSourceId('')
    setGraphMode(nextMode)

    if (nextMode === 'drawParentChild') {
      setStatus({
        type: 'info',
        message: 'Draw mode: click the parent node, then click the child node.',
      })
      return
    }

    if (nextMode === 'drawSpouse') {
      setStatus({
        type: 'info',
        message: 'Draw mode: click one partner node, then click the other partner node.',
      })
      return
    }

    setStatus({ type: 'info', message: 'Graph mode set to view.' })
  }

  const handleGraphNodeClick = (personId) => {
    if (graphMode === 'view') {
      setEditingPersonId(personId)
      return
    }

    const clickedPerson = personById.get(personId)

    if (!clickedPerson) {
      return
    }

    if (!pendingLinkSourceId) {
      setPendingLinkSourceId(personId)
      setStatus({
        type: 'info',
        message:
          graphMode === 'drawParentChild'
            ? `${clickedPerson.name} selected as parent. Now click the child.`
            : `${clickedPerson.name} selected as first partner. Now click the second partner.`,
      })
      return
    }

    if (pendingLinkSourceId === personId) {
      setStatus({
        type: 'error',
        message: 'Choose a different second person to create a relationship.',
      })
      return
    }

    const linked =
      graphMode === 'drawParentChild'
        ? createParentChildLink(pendingLinkSourceId, personId)
        : createSpouseLink(pendingLinkSourceId, personId)

    if (linked) {
      setPendingLinkSourceId('')
    }
  }

  const handleGraphWheel = (event) => {
    if (!event.ctrlKey && !event.metaKey) {
      return
    }

    event.preventDefault()

    if (event.deltaY < 0) {
      changeGraphZoom(ZOOM_STEP)
      return
    }

    changeGraphZoom(-ZOOM_STEP)
  }

  const resetGraphView = () => {
    setZoom(1)
    const container = graphScrollRef.current

    if (container) {
      container.scrollLeft = 0
      container.scrollTop = 0
    }
  }

  const removeParentChildLink = (targetParentId, targetChildId) => {
    const parent = personById.get(targetParentId)
    const child = personById.get(targetChildId)

    setDb((prev) => ({
      ...prev,
      parentChild: prev.parentChild.filter(
        (link) =>
          !(link.parentId === targetParentId && link.childId === targetChildId),
      ),
    }))

    setStatus({
      type: 'success',
      message: `Removed parent-child link between ${parent?.name ?? 'Unknown'} and ${child?.name ?? 'Unknown'}.`,
    })
  }

  const removeSpouseLink = (firstId, secondId) => {
    const first = personById.get(firstId)
    const second = personById.get(secondId)
    const [a, b] = [firstId, secondId].sort()

    setDb((prev) => ({
      ...prev,
      spouses: prev.spouses.filter((link) => !(link.a === a && link.b === b)),
    }))

    setStatus({
      type: 'success',
      message: `Removed spouse link between ${first?.name ?? 'Unknown'} and ${second?.name ?? 'Unknown'}.`,
    })
  }

  const reorderPersonRelationships = (sourceOrderKey, targetOrderKey) => {
    if (!editingPerson) {
      return
    }

    setDb((prev) =>
      applyRelationshipReorder(
        prev,
        editingPerson.id,
        sourceOrderKey,
        targetOrderKey,
      ),
    )
  }

  const deletePerson = (targetPersonId) => {
    const person = personById.get(targetPersonId)

    if (!person) {
      setStatus({ type: 'error', message: 'Person not found.' })
      return
    }

    setDb((prev) => ({
      ...prev,
      people: prev.people.filter((entry) => entry.id !== targetPersonId),
      parentChild: prev.parentChild.filter(
        (link) =>
          link.parentId !== targetPersonId && link.childId !== targetPersonId,
      ),
      spouses: prev.spouses.filter(
        (link) => link.a !== targetPersonId && link.b !== targetPersonId,
      ),
    }))

    setParentId((current) => (current === targetPersonId ? '' : current))
    setChildId((current) => (current === targetPersonId ? '' : current))
    setPartnerAId((current) => (current === targetPersonId ? '' : current))
    setPartnerBId((current) => (current === targetPersonId ? '' : current))
    setEditingPersonId((current) => (current === targetPersonId ? '' : current))
    setPendingLinkSourceId((current) => (current === targetPersonId ? '' : current))
    setHoveredNodeId((current) => (current === targetPersonId ? '' : current))
    setHoveredNodeAction((current) =>
      current.startsWith(`${targetPersonId}:`) ? '' : current,
    )
    setManualNodePositions((current) => {
      if (!current[targetPersonId]) {
        return current
      }

      const next = { ...current }
      delete next[targetPersonId]
      return next
    })

    setStatus({
      type: 'success',
      message: `Deleted ${person.name} and removed all linked relationships.`,
    })
  }

  const clearDb = () => {
    setDb(EMPTY_DB)
    setParentId('')
    setChildId('')
    setPartnerAId('')
    setPartnerBId('')
    setEditingPersonId('')
    setPendingLinkSourceId('')
    setHoveredNodeId('')
    setHoveredNodeAction('')
    setManualNodePositions({})
    setIsNodeDragging(false)
    nodeDragRef.current = null
    setQuickAddModal(null)
    setGraphMode('view')
    setZoom(1)
    setStatus({ type: 'info', message: 'All local data cleared.' })
  }

  const openQuickAddModal = (type, sourceId) => {
    const source = personById.get(sourceId)

    if (!source) {
      setStatus({ type: 'error', message: 'Person not found.' })
      return
    }

    setEditingPersonId('')

    if (type === 'child') {
      const spouseIds = db.spouses
        .filter((link) => link.a === source.id || link.b === source.id)
        .map((link) => (link.a === source.id ? link.b : link.a))
        .filter((id) => personById.has(id))
      const spouseId = spouseIds.length === 1 ? spouseIds[0] : ''

      setQuickAddModal({
        type,
        sourceId,
        name: '',
        spouseId,
        includeSpouseParent: Boolean(spouseId),
      })

      return
    }

    setQuickAddModal({
      type,
      sourceId,
      name: '',
      spouseId: '',
      includeSpouseParent: false,
    })
  }

  const submitQuickAddModal = (event) => {
    event.preventDefault()

    if (!quickAddModal) {
      return
    }

    const source = personById.get(quickAddModal.sourceId)

    if (!source) {
      setQuickAddModal(null)
      setStatus({ type: 'error', message: 'Selected person was not found.' })
      return
    }

    const relatedPerson = addPersonRecord(quickAddModal.name)

    if (!relatedPerson) {
      setStatus({
        type: 'error',
        message:
          quickAddModal.type === 'child'
            ? 'Please enter a child name.'
            : 'Please enter a spouse name.',
      })
      return
    }

    if (quickAddModal.type === 'child') {
      const includeSpouseParent =
        quickAddModal.includeSpouseParent && Boolean(quickAddModal.spouseId)
      const spouseName = includeSpouseParent
        ? personById.get(quickAddModal.spouseId)?.name
        : ''

      setDb((prev) => ({
        ...prev,
        people: [...prev.people, relatedPerson],
        parentChild: [
          ...prev.parentChild,
          { parentId: source.id, childId: relatedPerson.id },
          ...(includeSpouseParent
            ? [{ parentId: quickAddModal.spouseId, childId: relatedPerson.id }]
            : []),
        ],
      }))

      setQuickAddModal(null)
      setStatus({
        type: 'success',
        message: `Added ${relatedPerson.name} as child of ${source.name}${spouseName ? ` and ${spouseName}` : ''}.`,
      })
      return
    }

    const [a, b] = [source.id, relatedPerson.id].sort()

    setDb((prev) => ({
      ...prev,
      people: [...prev.people, relatedPerson],
      spouses: [...prev.spouses, { a, b }],
    }))

    setQuickAddModal(null)
    setStatus({
      type: 'success',
      message: `Added ${relatedPerson.name} and linked spouse relationship with ${source.name}.`,
    })
  }

  const quickAddChildFromGraph = (parentNodeId) => {
    openQuickAddModal('child', parentNodeId)
  }

  const quickAddSpouseFromGraph = (personId) => {
    openQuickAddModal('spouse', personId)
  }

  const jumpToAddPersonForm = () => {
    if (!personNameInputRef.current) {
      return
    }

    personNameInputRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    personNameInputRef.current.focus()
  }

  const activeDrawSource = pendingLinkSourceId
    ? personById.get(pendingLinkSourceId)
    : null
  const quickAddSourcePerson = quickAddModal
    ? personById.get(quickAddModal.sourceId)
    : null
  const quickAddSpouseForChild =
    quickAddModal && quickAddModal.spouseId
      ? personById.get(quickAddModal.spouseId)
      : null
  const graphCanvasWidth = Math.round(graphLayout.width * zoom)
  const graphCanvasHeight = Math.round(graphLayout.height * zoom)

  const getNodeActionMeta = (nodeId, type) => {
    const key = `${nodeId}:${type}`
    const expanded = hoveredNodeAction === key
    const width =
      type === 'child' ? (expanded ? 56 : 16) : expanded ? 64 : 16
    const label = expanded ? `+ ${type}` : '+'

    return {
      key,
      expanded,
      width,
      label,
    }
  }

  const getNodeActionRect = (node, type) => {
    const action = getNodeActionMeta(node.id, type)
    const x =
      type === 'child'
        ? node.x + node.width / 2 - action.width / 2
        : node.x + node.width - 8
    const y =
      type === 'child'
        ? node.y + node.height - 8
        : node.y + node.height / 2 - 8

    return {
      ...action,
      type,
      nodeId: node.id,
      x,
      y,
      width: action.width,
      height: 16,
      hitX: x - 12,
      hitY: y - 12,
      hitWidth: action.width + 24,
      hitHeight: 40,
    }
  }

  const getGraphPointFromEvent = (event) => {
    const canvas = graphCanvasRef.current

    if (!canvas) {
      return null
    }

    const bounds = canvas.getBoundingClientRect()

    return {
      x: (event.clientX - bounds.left) / zoom,
      y: (event.clientY - bounds.top) / zoom,
    }
  }

  const findNodeAtPoint = (x, y) => {
    for (let index = graphNodes.length - 1; index >= 0; index -= 1) {
      const node = graphNodes[index]

      if (
        x >= node.x &&
        x <= node.x + node.width &&
        y >= node.y &&
        y <= node.y + node.height
      ) {
        return node
      }
    }

    return null
  }

  const findActionAtPoint = (x, y) => {
    for (let index = graphNodes.length - 1; index >= 0; index -= 1) {
      const node = graphNodes[index]
      const childAction = getNodeActionRect(node, 'child')
      const spouseAction = getNodeActionRect(node, 'spouse')

      if (
        x >= childAction.hitX &&
        x <= childAction.hitX + childAction.hitWidth &&
        y >= childAction.hitY &&
        y <= childAction.hitY + childAction.hitHeight
      ) {
        return childAction
      }

      if (
        x >= spouseAction.hitX &&
        x <= spouseAction.hitX + spouseAction.hitWidth &&
        y >= spouseAction.hitY &&
        y <= spouseAction.hitY + spouseAction.hitHeight
      ) {
        return spouseAction
      }
    }

    return null
  }

  const handleCanvasMouseDown = (event) => {
    if (event.button !== 0) {
      return
    }

    const point = getGraphPointFromEvent(event)

    if (!point) {
      return
    }

    const action = findActionAtPoint(point.x, point.y)

    if (action) {
      event.preventDefault()
      event.stopPropagation()
      setHoveredNodeId(action.nodeId)
      setHoveredNodeAction(action.key)

      if (action.type === 'child') {
        quickAddChildFromGraph(action.nodeId)
      } else {
        quickAddSpouseFromGraph(action.nodeId)
      }

      return
    }

    const node = findNodeAtPoint(point.x, point.y)

    if (!node) {
      setHoveredNodeId('')
      setHoveredNodeAction('')
      return
    }

    event.preventDefault()
    event.stopPropagation()
    setHoveredNodeId(node.id)
    setHoveredNodeAction('')

    if (graphMode !== 'view') {
      handleGraphNodeClick(node.id)
      return
    }

    nodeDragRef.current = {
      nodeId: node.id,
      startX: point.x,
      startY: point.y,
      originX: node.x,
      originY: node.y,
      moved: false,
    }
  }

  const handleCanvasMouseMove = (event) => {
    const point = getGraphPointFromEvent(event)

    if (!point) {
      return
    }

    const dragState = nodeDragRef.current

    if (dragState) {
      const movingNode = graphNodes.find((node) => node.id === dragState.nodeId)

      if (!movingNode) {
        nodeDragRef.current = null
        setIsNodeDragging(false)
        return
      }

      const deltaX = point.x - dragState.startX
      const deltaY = point.y - dragState.startY

      if (!dragState.moved && (Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2)) {
        dragState.moved = true
        setIsNodeDragging(true)
      }

      if (dragState.moved) {
        const maxX = Math.max(0, graphLayout.width - movingNode.width)
        const maxY = Math.max(0, graphLayout.height - movingNode.height)
        const nextX = clamp(dragState.originX + deltaX, 0, maxX)
        const nextY = clamp(dragState.originY + deltaY, 0, maxY)

        setManualNodePositions((current) => {
          const currentPosition = current[movingNode.id] ?? {
            x: movingNode.x,
            y: movingNode.y,
          }

          if (
            Math.abs(currentPosition.x - nextX) < 0.5 &&
            Math.abs(currentPosition.y - nextY) < 0.5
          ) {
            return current
          }

          return {
            ...current,
            [movingNode.id]: {
              x: nextX,
              y: nextY,
            },
          }
        })
      }

      return
    }

    const action = findActionAtPoint(point.x, point.y)

    if (action) {
      setHoveredNodeId(action.nodeId)
      setHoveredNodeAction(action.key)
      return
    }

    const hoveredNode = findNodeAtPoint(point.x, point.y)
    setHoveredNodeId(hoveredNode ? hoveredNode.id : '')
    setHoveredNodeAction('')
  }

  const finishCanvasNodeDrag = (shouldTriggerClick) => {
    const dragState = nodeDragRef.current

    if (!dragState) {
      return
    }

    nodeDragRef.current = null
    setIsNodeDragging(false)

    if (!dragState.moved && shouldTriggerClick && graphMode === 'view') {
      handleGraphNodeClick(dragState.nodeId)
    }
  }

  const handleCanvasMouseUp = () => {
    finishCanvasNodeDrag(true)
  }

  const handleCanvasMouseLeave = () => {
    finishCanvasNodeDrag(false)
    setHoveredNodeId('')
    setHoveredNodeAction('')
  }

  const canvasCursor = isNodeDragging
    ? 'grabbing'
    : hoveredNodeAction
      ? 'pointer'
      : hoveredNodeId
        ? graphMode === 'view'
          ? 'grab'
          : 'pointer'
        : 'default'

  useEffect(() => {
    const canvas = graphCanvasRef.current

    if (!canvas) {
      return
    }

    const context = canvas.getContext('2d')

    if (!context) {
      return
    }

    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(graphCanvasWidth * dpr))
    canvas.height = Math.max(1, Math.round(graphCanvasHeight * dpr))
    canvas.style.width = `${graphCanvasWidth}px`
    canvas.style.height = `${graphCanvasHeight}px`

    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.clearRect(0, 0, graphCanvasWidth, graphCanvasHeight)
    context.scale(zoom, zoom)

    const drawRoundedRect = (x, y, width, height, radius) => {
      const safeRadius = Math.min(radius, width / 2, height / 2)

      context.beginPath()
      context.moveTo(x + safeRadius, y)
      context.arcTo(x + width, y, x + width, y + height, safeRadius)
      context.arcTo(x + width, y + height, x, y + height, safeRadius)
      context.arcTo(x, y + height, x, y, safeRadius)
      context.arcTo(x, y, x + width, y, safeRadius)
      context.closePath()
    }

    const drawArrowHead = (fromX, fromY, toX, toY) => {
      const angle = Math.atan2(toY - fromY, toX - fromX)
      const size = 7

      context.beginPath()
      context.moveTo(toX, toY)
      context.lineTo(
        toX - size * Math.cos(angle - Math.PI / 6),
        toY - size * Math.sin(angle - Math.PI / 6),
      )
      context.lineTo(
        toX - size * Math.cos(angle + Math.PI / 6),
        toY - size * Math.sin(angle + Math.PI / 6),
      )
      context.closePath()
      context.fillStyle = '#0f6d84'
      context.fill()
    }

    const drawParentCurve = (startX, startY, endX, endY) => {
      const midpointY = startY + (endY - startY) / 2
      const controlOffset = Math.max(24, Math.abs(midpointY - startY))
      const cp1x = startX
      const cp1y = startY + controlOffset
      const cp2x = endX
      const cp2y = endY - controlOffset

      context.beginPath()
      context.moveTo(startX, startY)
      context.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, endX, endY)
      context.stroke()

      const tangentPointX = cp2x
      const tangentPointY = cp2y
      drawArrowHead(tangentPointX, tangentPointY, endX, endY)
    }

    context.lineWidth = 2
    context.lineCap = 'round'
    context.lineJoin = 'round'

    context.save()
    context.setLineDash([6, 4])
    context.strokeStyle = '#b43333'
    graphLinks.spouseLinks.forEach((link) => {
      context.beginPath()
      context.moveTo(link.startX, link.startY)
      context.lineTo(link.endX, link.endY)
      context.stroke()
    })
    context.restore()

    context.strokeStyle = '#0f6d84'
    graphLinks.parentChildLinks.forEach((link) => {
      if (link.type === 'collapsed') {
        context.beginPath()
        context.moveTo(link.leftX, link.startY)
        context.lineTo(link.rightX, link.startY)
        context.stroke()
      }

      drawParentCurve(link.startX, link.startY, link.endX, link.endY)
    })

    graphNodes.forEach((node) => {
      const isSelected = pendingLinkSourceId === node.id
      const isNodeHovered = hoveredNodeId === node.id
      const hasActionHover = hoveredNodeAction.startsWith(`${node.id}:`)
      const showActions = isNodeHovered || hasActionHover

      drawRoundedRect(node.x, node.y, node.width, node.height, 12)
      context.fillStyle = isSelected ? '#e8f7fa' : '#ffffff'
      context.fill()
      context.strokeStyle = isSelected ? '#0f6d84' : '#9fc1c9'
      context.lineWidth = isSelected ? 2.4 : 1.5
      context.stroke()

      context.fillStyle = '#123c43'
      context.font = '700 12px system-ui'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(node.label, node.x + node.width / 2, node.y + node.height / 2)

      if (!showActions) {
        return
      }

      const childAction = getNodeActionRect(node, 'child')
      const spouseAction = getNodeActionRect(node, 'spouse')

      drawRoundedRect(childAction.x, childAction.y, childAction.width, childAction.height, 8)
      context.fillStyle = hoveredNodeAction === childAction.key ? '#1691ad' : '#0f6d84'
      context.fill()
      context.strokeStyle = '#ffffff'
      context.lineWidth = 1
      context.stroke()
      context.fillStyle = '#ffffff'
      context.font = '700 10px system-ui'
      context.fillText(
        childAction.label,
        childAction.x + childAction.width / 2,
        childAction.y + childAction.height / 2,
      )

      drawRoundedRect(
        spouseAction.x,
        spouseAction.y,
        spouseAction.width,
        spouseAction.height,
        8,
      )
      context.fillStyle = hoveredNodeAction === spouseAction.key ? '#d14b4b' : '#b43333'
      context.fill()
      context.strokeStyle = '#ffffff'
      context.lineWidth = 1
      context.stroke()
      context.fillStyle = '#ffffff'
      context.fillText(
        spouseAction.label,
        spouseAction.x + spouseAction.width / 2,
        spouseAction.y + spouseAction.height / 2,
      )
    })
  }, [
    graphCanvasHeight,
    graphCanvasWidth,
    graphLayout.height,
    graphLayout.width,
    graphLinks.parentChildLinks,
    graphLinks.spouseLinks,
    graphNodes,
    hoveredNodeAction,
    hoveredNodeId,
    pendingLinkSourceId,
    zoom,
  ])

  return (
    <div className="app-shell container-xl py-4">
      <header className="mb-4">
        <p className="eyebrow mb-1">Family Tree</p>
        <h1 className="mb-2">Relationship Builder</h1>
        <p className="subtext mb-0">
          Local-first React UI. Data is saved in your browser with localStorage.
        </p>
      </header>

      <main className="row g-3">
        <section className="col-12 col-lg-4">
          <div className="panel card h-100">
            <div className="card-body">
              <h2 className="h5">Add Person</h2>
              <form onSubmit={addPerson} className="stack">
            <label htmlFor="personName" className="form-label mb-1">Full name</label>
            <input
              id="personName"
              ref={personNameInputRef}
              value={personName}
              onChange={(event) => setPersonName(event.target.value)}
              placeholder="e.g. Maria Johnson"
              autoComplete="off"
              className="form-control"
            />
            <button type="submit" className="btn btn-primary">Add Person</button>
          </form>
            </div>
          </div>
        </section>

        <section className="col-12 col-lg-4">
          <div className="panel card h-100">
            <div className="card-body">
              <h2 className="h5">Add Parent-Child</h2>
              <form onSubmit={addParentChild} className="stack">
            <label htmlFor="parentSelect" className="form-label mb-1">Parent</label>
            <select
              id="parentSelect"
              value={parentId}
              onChange={(event) => setParentId(event.target.value)}
              className="form-select"
            >
              <option value="">Select a parent</option>
              {sortedPeople.map((person) => (
                <option value={person.id} key={person.id}>
                  {person.name}
                </option>
              ))}
            </select>

            <label htmlFor="childSelect" className="form-label mb-1">Child</label>
            <select
              id="childSelect"
              value={childId}
              onChange={(event) => setChildId(event.target.value)}
              className="form-select"
            >
              <option value="">Select a child</option>
              {sortedPeople.map((person) => (
                <option value={person.id} key={person.id}>
                  {person.name}
                </option>
              ))}
            </select>

            <button type="submit" disabled={sortedPeople.length < 2} className="btn btn-primary">
              Add Parent-Child Link
            </button>
          </form>
            </div>
          </div>
        </section>

        <section className="col-12 col-lg-4">
          <div className="panel card h-100">
            <div className="card-body">
              <h2 className="h5">Add Husband-Wife</h2>
              <form onSubmit={addSpouse} className="stack">
            <label htmlFor="partnerA" className="form-label mb-1">Partner 1</label>
            <select
              id="partnerA"
              value={partnerAId}
              onChange={(event) => setPartnerAId(event.target.value)}
              className="form-select"
            >
              <option value="">Select first partner</option>
              {sortedPeople.map((person) => (
                <option value={person.id} key={person.id}>
                  {person.name}
                </option>
              ))}
            </select>

            <label htmlFor="partnerB" className="form-label mb-1">Partner 2</label>
            <select
              id="partnerB"
              value={partnerBId}
              onChange={(event) => setPartnerBId(event.target.value)}
              className="form-select"
            >
              <option value="">Select second partner</option>
              {sortedPeople.map((person) => (
                <option value={person.id} key={person.id}>
                  {person.name}
                </option>
              ))}
            </select>

            <button type="submit" disabled={sortedPeople.length < 2} className="btn btn-primary">
              Add Husband-Wife Link
            </button>
          </form>
            </div>
          </div>
        </section>

        <section className="col-12">
          <div className="panel results card">
            <div className="card-body">
              <div className="results-title">
            <h2 className="h5 mb-0">People & Links</h2>
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={clearDb}>
              Clear Local Data
            </button>
          </div>

          {sortedPeople.length === 0 ? (
            <p className="empty">No people added yet.</p>
          ) : (
            <ul className="people-list list-unstyled">
              {relationshipView.map((person) => (
                <li key={person.id}>
                  <div className="person-header">
                    <h3 className="h6 mb-0">{person.name}</h3>
                    <div className="person-actions">
                      <button
                        type="button"
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => setEditingPersonId(person.id)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => deletePerson(person.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                  <p>
                    <strong>Parents:</strong>{' '}
                    {person.parents.length ? person.parents.join(', ') : 'None'}
                  </p>
                  <p>
                    <strong>Children:</strong>{' '}
                    {person.children.length ? person.children.join(', ') : 'None'}
                  </p>
                  <p>
                    <strong>Spouse:</strong>{' '}
                    {person.spouses.length ? person.spouses.join(', ') : 'None'}
                  </p>
                </li>
              ))}
            </ul>
          )}
            </div>
          </div>
        </section>

        <section className="col-12">
          <div className="panel graph-panel results card">
            <div className="card-body">
          <div className="results-title">
            <h2 className="h5 mb-0">Relationship Graph</h2>
            <div className="d-flex gap-2">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={jumpToAddPersonForm}
              >
                Add New Person
              </button>
              <a href="/chart" className="btn btn-outline-primary btn-sm">
                Full Screen Mode
              </a>
            </div>
          </div>
          <div className="graph-toolbar">
            <div className="graph-mode-group">
              <button
                type="button"
                className={`btn btn-outline-secondary btn-sm ${graphMode === 'view' ? 'active-mode' : ''}`}
                onClick={() => setGraphInteractionMode('view')}
              >
                View
              </button>
              <button
                type="button"
                className={`btn btn-outline-secondary btn-sm ${graphMode === 'drawParentChild' ? 'active-mode' : ''}`}
                onClick={() => setGraphInteractionMode('drawParentChild')}
              >
                Draw Parent-Child
              </button>
              <button
                type="button"
                className={`btn btn-outline-secondary btn-sm ${graphMode === 'drawSpouse' ? 'active-mode' : ''}`}
                onClick={() => setGraphInteractionMode('drawSpouse')}
              >
                Draw Spouse
              </button>
            </div>

            <div className="graph-zoom-group">
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                onClick={() => changeGraphZoom(-ZOOM_STEP)}
              >
                -
              </button>
              <input
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={ZOOM_STEP}
                value={zoom}
                onChange={(event) => setGraphZoom(Number(event.target.value))}
                aria-label="Graph zoom"
              />
              <span className="zoom-label">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                onClick={() => changeGraphZoom(ZOOM_STEP)}
              >
                +
              </button>
              <button type="button" className="btn btn-outline-secondary btn-sm" onClick={resetGraphView}>
                Reset
              </button>
            </div>
          </div>
          <p className="graph-note">
            Parents are shown above children. Solid arrow: parent to child.
            Dashed line: spouse. Hold Ctrl/Cmd + mouse wheel to zoom.
            {graphMode !== 'view' &&
              ` ${activeDrawSource ? `Selected: ${activeDrawSource.name}. Choose the second person.` : 'Choose the first person.'}`}
          </p>

          {sortedPeople.length === 0 ? (
            <p className="empty">Add people to render the graph.</p>
          ) : (
            <div
              ref={graphScrollRef}
              className="graph-scroll"
              onWheel={handleGraphWheel}
            >
              <div className="graph-stage">
                <canvas
                  ref={graphCanvasRef}
                  className="family-graph"
                  role="img"
                  aria-label="Family relationship graph"
                  style={{ cursor: canvasCursor }}
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  onMouseLeave={handleCanvasMouseLeave}
                />
              </div>
            </div>
          )}
            </div>
          </div>
        </section>
      </main>

      <EditPersonModal
        person={editingPerson}
        relationships={editableRelationships}
        onClose={() => setEditingPersonId('')}
        onRemoveParentChild={removeParentChildLink}
        onRemoveSpouse={removeSpouseLink}
        onDeletePerson={deletePerson}
        onReorderRelationship={reorderPersonRelationships}
      />

      {quickAddModal && quickAddSourcePerson && (
        <div className="ft-overlay" onClick={() => setQuickAddModal(null)} role="presentation">
          <section
            className="ft-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="quick-add-title"
            onClick={(event) => event.stopPropagation()}
          >
            <form onSubmit={submitQuickAddModal} className="stack">
              <div className="ft-modal-header">
                <h2 id="quick-add-title">
                  {quickAddModal.type === 'child'
                    ? `Add Child for ${quickAddSourcePerson.name}`
                    : `Add Spouse for ${quickAddSourcePerson.name}`}
                </h2>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  onClick={() => setQuickAddModal(null)}
                >
                  Close
                </button>
              </div>

              <div>
                <label htmlFor="quick-add-name" className="form-label mb-1">
                  {quickAddModal.type === 'child' ? 'Child name' : 'Spouse name'}
                </label>
                <input
                  id="quick-add-name"
                  className="form-control"
                  autoFocus
                  value={quickAddModal.name}
                  onChange={(event) =>
                    setQuickAddModal((current) =>
                      current ? { ...current, name: event.target.value } : current,
                    )
                  }
                  placeholder={
                    quickAddModal.type === 'child'
                      ? 'e.g. Alex Johnson'
                      : 'e.g. Jamie Parker'
                  }
                />
              </div>

              {quickAddModal.type === 'child' && quickAddModal.spouseId && (
                <div className="form-check">
                  <input
                    id="quick-add-include-spouse"
                    className="form-check-input"
                    type="checkbox"
                    checked={quickAddModal.includeSpouseParent}
                    onChange={(event) =>
                      setQuickAddModal((current) =>
                        current
                          ? { ...current, includeSpouseParent: event.target.checked }
                          : current,
                      )
                    }
                  />
                  <label htmlFor="quick-add-include-spouse" className="form-check-label">
                    Also add {quickAddSpouseForChild?.name ?? 'spouse'} as parent
                  </label>
                </div>
              )}

              <div className="d-flex gap-2 justify-content-end">
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  onClick={() => setQuickAddModal(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary btn-sm">
                  {quickAddModal.type === 'child' ? 'Add Child' : 'Add Spouse'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      <footer className={`status ${status.type}`}>{status.message}</footer>
    </div>
  )
}

export default App
