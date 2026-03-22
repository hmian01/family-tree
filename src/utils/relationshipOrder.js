function moveArrayItem(items, fromIndex, toIndex) {
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

function reorderScopedEntries(
  list,
  isInScope,
  getOrderKey,
  sourceOrderKey,
  targetOrderKey,
) {
  const scopedEntries = []

  list.forEach((entry, index) => {
    if (!isInScope(entry)) {
      return
    }

    scopedEntries.push({
      index,
      entry,
      orderKey: getOrderKey(entry),
    })
  })

  const fromIndex = scopedEntries.findIndex(
    (entry) => entry.orderKey === sourceOrderKey,
  )
  const toIndex = scopedEntries.findIndex(
    (entry) => entry.orderKey === targetOrderKey,
  )

  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
    return list
  }

  const reorderedScoped = moveArrayItem(scopedEntries, fromIndex, toIndex)
  const next = [...list]

  scopedEntries.forEach((entry, index) => {
    next[entry.index] = reorderedScoped[index].entry
  })

  return next
}

export function applyRelationshipReorder(
  db,
  personId,
  sourceOrderKey,
  targetOrderKey,
) {
  if (!personId || !sourceOrderKey || !targetOrderKey) {
    return db
  }

  if (sourceOrderKey === targetOrderKey) {
    return db
  }

  const sourceType = sourceOrderKey.split(':')[0]
  const targetType = targetOrderKey.split(':')[0]

  if (sourceType !== targetType) {
    return db
  }

  if (sourceType === 'child') {
    const nextParentChild = reorderScopedEntries(
      db.parentChild,
      (link) => link.parentId === personId,
      (link) => `child:${link.childId}`,
      sourceOrderKey,
      targetOrderKey,
    )

    if (nextParentChild === db.parentChild) {
      return db
    }

    return {
      ...db,
      parentChild: nextParentChild,
    }
  }

  if (sourceType === 'spouse') {
    const nextSpouses = reorderScopedEntries(
      db.spouses,
      (link) => link.a === personId || link.b === personId,
      (link) => `spouse:${link.a === personId ? link.b : link.a}`,
      sourceOrderKey,
      targetOrderKey,
    )

    if (nextSpouses === db.spouses) {
      return db
    }

    return {
      ...db,
      spouses: nextSpouses,
    }
  }

  return db
}
