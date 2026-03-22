import { useEffect, useRef, useState } from 'react'

function EditPersonModal({
  person,
  relationships,
  onClose,
  onRemoveParentChild,
  onRemoveSpouse,
  onDeletePerson,
  onReorderRelationship,
}) {
  const [draggingOrderKey, setDraggingOrderKey] = useState('')
  const draggingOrderKeyRef = useRef('')

  useEffect(() => {
    setDraggingOrderKey('')
    draggingOrderKeyRef.current = ''
  }, [person?.id])

  if (!person) {
    return null
  }

  return (
    <div className="ft-overlay" onClick={onClose} role="presentation">
      <section
        className="ft-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-person-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ft-modal-header">
          <h2 id="edit-person-title">Edit {person.name}</h2>
          <div className="d-flex gap-2">
            {onDeletePerson && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => onDeletePerson(person.id)}
              >
                Delete Person
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>

        {relationships.length === 0 ? (
          <p className="empty">No relationships to remove.</p>
        ) : (
          <ul className="relationship-list">
            {relationships.map((relationship) => (
              <li
                key={relationship.key}
                draggable={Boolean(onReorderRelationship && relationship.orderKey)}
                className={
                  draggingOrderKey &&
                  relationship.orderKey &&
                  draggingOrderKey === relationship.orderKey
                    ? 'relationship-dragging'
                    : relationship.orderKey
                      ? 'relationship-draggable'
                      : ''
                }
                onDragStart={(event) => {
                  if (!relationship.orderKey || !onReorderRelationship) {
                    return
                  }

                  setDraggingOrderKey(relationship.orderKey)
                  draggingOrderKeyRef.current = relationship.orderKey
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', relationship.orderKey)
                }}
                onDragOver={(event) => {
                  if (
                    !onReorderRelationship ||
                    !relationship.orderKey
                  ) {
                    return
                  }

                  const sourceOrderKey =
                    draggingOrderKeyRef.current ||
                    event.dataTransfer.getData('text/plain')

                  if (
                    !sourceOrderKey ||
                    sourceOrderKey === relationship.orderKey
                  ) {
                    return
                  }

                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                }}
                onDrop={(event) => {
                  if (!onReorderRelationship || !relationship.orderKey) {
                    return
                  }

                  event.preventDefault()
                  const sourceOrderKey =
                    draggingOrderKeyRef.current ||
                    event.dataTransfer.getData('text/plain')

                  if (
                    sourceOrderKey &&
                    sourceOrderKey !== relationship.orderKey
                  ) {
                    onReorderRelationship(sourceOrderKey, relationship.orderKey)
                  }

                  draggingOrderKeyRef.current = ''
                  setDraggingOrderKey('')
                }}
                onDragEnd={() => {
                  draggingOrderKeyRef.current = ''
                  setDraggingOrderKey('')
                }}
              >
                <span className="relationship-label">
                  {relationship.orderKey ? (
                    <span className="relationship-drag-handle" aria-hidden="true">
                      ::
                    </span>
                  ) : null}
                  {relationship.label}
                </span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    if (relationship.type === 'parentChild') {
                      onRemoveParentChild(relationship.parentId, relationship.childId)
                      return
                    }

                    onRemoveSpouse(relationship.a, relationship.b)
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default EditPersonModal
