import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  CircleUserRound,
  LogOut,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  WandSparkles,
} from 'lucide-react'
import '../../styles/documentsReference.css'

/* The one sidebar, for every workspace.

   Its structure is the document workspace's, because that is the one that was
   designed properly: the wordmark on top (it is the way home), a collapse
   control, the actions that start something new, a search that filters the
   list, the history grouped by day, and what this workspace is about pinned at
   the bottom. A document workspace fills the history with conversations, a
   video workspace with the recordings it knows, a workspace list with files --
   the same shape, the same reading rhythm, one component.

   Everything is a prop, nothing is imported from the page that uses it, so a
   change here lands in all three at once instead of in one of them.

   The markup keeps the `sidebar-*` class names and `.docs-app` values on
   purpose: the visual language already lives in documentsReference.css, and
   copying it into a second file only creates a second thing to keep in sync.
   The scope wrapper is `display:contents`, so it provides the tokens without
   adding a box to the page's own flex or grid. */

function groupFor(timestamp) {
  if (!timestamp) return 'Earlier'
  const seconds = typeof timestamp === 'number'
    ? timestamp > 1e12 ? timestamp / 1000 : timestamp
    : Date.parse(timestamp) / 1000
  if (!Number.isFinite(seconds)) return 'Earlier'
  const days = (Date.now() / 1000 - seconds) / 86400
  if (days < 1) return 'Today'
  if (days < 7) return 'Previous 7 days'
  return 'Earlier'
}

const GROUP_ORDER = ['Today', 'Previous 7 days', 'Earlier']

/* What the account's menu holds, in the order a reader looks for it: the two
   things about the product, then the three things about themselves, then the
   way out. Each one names a panel, and the panel is where the honesty lives --
   "Upgrade plan" opens one that says plans are not open yet rather than a
   pricing page with nothing behind it. */
const ACCOUNT_MENU = [
  { key: 'upgrade', label: 'Upgrade plan', icon: Sparkles },
  { key: 'personalization', label: 'Personalization', icon: WandSparkles },
  { key: 'profile', label: 'Profile', icon: CircleUserRound },
  { key: 'settings', label: 'Settings', icon: Settings },
]
const ACCOUNT_HELP = { key: 'help', label: 'Help', icon: CircleHelp }

function AccountRow({ entry, onChoose }) {
  const Icon = entry.icon
  return (
    <button
      type="button"
      className="account-menu-item"
      onClick={() => onChoose(entry.key)}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{entry.label}</span>
    </button>
  )
}

export default function AppSidebar({
  collapsed = false,
  open = false,
  onToggle,
  onClose,
  brandHref = '/',
  brandLabel = 'ChronoMark',
  actions = [],
  search = null,
  items = [],
  activeId = null,
  onSelectItem,
  onDeleteItem,
  onRenameItem = null,
  onPinItem = null,
  emptyText = 'Nothing here yet.',
  children = null,
  footerLabel = '',
  footerIcon = null,
  footerTitle = '',
  footerMeta = '',
  footerNote = '',
  footer = null,
  footerAction = null,
  // Who is reading, and what they can do from here. It lives down here rather
  // than in the header: the header belongs to the page, the account belongs to
  // the app. `onAction(key)` names a panel of the account's own, `onSignOut`
  // is the way out.
  account = null,
}) {
  const [query, setQuery] = useState('')
  // The name of a conversation is the reader's to change: one double click puts
  // it in a field, Enter keeps it, Escape forgets it.
  const [editingId, setEditingId] = useState(null)
  const [draftTitle, setDraftTitle] = useState('')
  // Which row has its little menu open.
  const [menuFor, setMenuFor] = useState(null)
  // The account's menu, and the box it was opened from. It is drawn in a
  // portal, so it needs the trigger in viewport coordinates instead of CSS
  // positioning: the sidebar clips its children, and the mobile drawer even
  // transforms them.
  const [accountOpen, setAccountOpen] = useState(false)
  const [accountBox, setAccountBox] = useState(null)
  // The sidebar shapes itself once on mount; only a change after that is a
  // reason to take the menu away.
  const shaped = useRef(false)

  useEffect(() => {
    if (!accountOpen) return undefined
    const close = () => setAccountOpen(false)
    const onKey = (event) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    // The menu is anchored to a fixed box, so anything that moves the sidebar
    // takes it away rather than leaving it pointing at the wrong row.
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [accountOpen])

  useEffect(() => {
    if (!shaped.current) {
      shaped.current = true
      return
    }
    setAccountOpen(false)
  }, [collapsed, open])

  const openAccountMenu = (element) => {
    const rect = element.getBoundingClientRect()
    const width = Math.min(288, Math.max(200, window.innerWidth - 24))
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))
    // Upwards by default: the account sits at the foot of the sidebar. It turns
    // into a downward menu only where there is no room above.
    const box = rect.top > 360
      ? { left, width, bottom: Math.round(window.innerHeight - rect.top + 8) }
      : { left, width, top: Math.round(rect.bottom + 8) }
    setAccountBox(box)
    setAccountOpen(true)
  }

  const chooseAccount = (key) => {
    setAccountOpen(false)
    account?.onAction?.(key)
  }

  useEffect(() => {
    if (!menuFor) return undefined
    const close = () => setMenuFor(null)
    const onKey = (event) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  const startRename = (item) => {
    if (!onRenameItem || item.renamable === false) return
    setEditingId(item.id)
    setDraftTitle(item.title || '')
  }

  const commitRename = () => {
    const value = draftTitle.trim()
    if (editingId && value) onRenameItem?.(editingId, value)
    setEditingId(null)
    setDraftTitle('')
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter((item) => String(item.title || '').toLowerCase().includes(needle))
  }, [items, query])

  const groups = useMemo(() => {
    const buckets = new Map()
    visible.forEach((item) => {
      // An item may name its own group ("Library"); everything else falls back
      // to the day it was last touched.
      const key = item.group || groupFor(item.updated_at)
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(item)
    })
    const named = [...buckets.keys()].filter((key) => !GROUP_ORDER.includes(key))
    return [...named, ...GROUP_ORDER.filter((key) => buckets.has(key))].map((key) => [
      key,
      buckets.get(key),
    ])
  }, [visible])

  const showFooter = Boolean(footer || footerTitle || footerNote)

  return (
    <div className="docs-app dark side-scope" style={{ display: 'contents' }}>
      <div
        className={`sidebar-backdrop${open ? ' visible' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className={`sidebar${collapsed ? ' collapsed' : ''}${open ? ' mobile-open' : ''}`}>
        <div className="sidebar-top">
          <a href={brandHref} className="sidebar-brand" title={`${brandLabel} — home`}>
            <span className="sidebar-copy sidebar-brand-name">{brandLabel}</span>
          </a>
          <button
            type="button"
            className="sidebar-icon"
            onClick={onToggle}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <PanelLeft size={18} />
          </button>
        </div>

        {/* A field, not a mode: the search sits where the eye already is, with
            the magnifier inside the box, and it never covers the list. */}
        {search ? (
          <div className="sidebar-search-field">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder={search.placeholder || 'Search'}
              aria-label={search.label || 'Search'}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        ) : null}

        <div className="sidebar-main-actions">
          {actions.map((action) => {
            const Icon = action.icon || Plus
            return (
              <button
                key={action.key || action.label}
                type="button"
                className={`sidebar-action${action.primary ? ' new-action' : ''}`}
                onClick={action.onClick}
                disabled={action.disabled}
                title={action.title || action.label}
              >
                <span className="sidebar-action-icon">
                  <Icon size={action.iconSize || 17} />
                </span>
                <span className="sidebar-copy">{action.label}</span>
              </button>
            )
          })}

        </div>



        {children ? <div className="sidebar-custom sidebar-copy">{children}</div> : null}

        <div className="sidebar-history">
          {visible.length === 0 ? (
            <p className="history-placeholder">
              {query ? 'Nothing matches that search.' : emptyText}
            </p>
          ) : (
            groups.map(([label, entries]) => (
              <div key={label} className="history-group">
                <p className="history-group-title sidebar-copy">{label}</p>
                {entries.map((item) => {
                  const ItemIcon = item.icon || null
                  return (
                    <div
                      key={item.id}
                      className={`history-item${item.id === activeId || item.active ? ' active' : ''}`}
                    >
                      {editingId === item.id ? (
                        <input
                          className="history-rename"
                          value={draftTitle}
                          autoFocus
                          aria-label={`Rename ${item.title}`}
                          onChange={(event) => setDraftTitle(event.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              commitRename()
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              setEditingId(null)
                              setDraftTitle('')
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="history-open"
                          onClick={() => onSelectItem?.(item.id)}
                          onDoubleClick={() => startRename(item)}
                          title={
                            onRenameItem && item.renamable !== false
                              ? `${item.title} — double-click to rename`
                              : item.title
                          }
                        >
                          {ItemIcon ? (
                            <ItemIcon size={14} />
                          ) : (
                            <span className="history-marker" aria-hidden="true" />
                          )}
                          <span>{item.title}</span>
                        </button>
                      )}
                      {(onDeleteItem && item.deletable !== false) || onPinItem ? (
                        <button
                          type="button"
                          className="history-delete"
                          onClick={(event) => {
                            event.stopPropagation()
                            setMenuFor(menuFor === item.id ? null : item.id)
                          }}
                          aria-label={`Options for ${item.title}`}
                          title="Options"
                        >
                          <MoreHorizontal size={14} />
                        </button>
                      ) : null}
                      {menuFor === item.id ? (
                        <div className="history-menu" onClick={(event) => event.stopPropagation()}>
                          {onPinItem ? (
                            <button
                              type="button"
                              onClick={() => {
                                onPinItem(item.id, !item.pinned)
                                setMenuFor(null)
                              }}
                            >
                              <Pin size={13} />
                              <span>{item.pinned ? 'Unpin' : 'Pin'}</span>
                            </button>
                          ) : null}
                          {onDeleteItem && item.deletable !== false ? (
                            <button
                              type="button"
                              className="is-danger"
                              onClick={() => {
                                onDeleteItem(item.id)
                                setMenuFor(null)
                              }}
                            >
                              <Trash2 size={13} />
                              <span>Delete</span>
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ))
          )}
        </div>

        {showFooter || account ? (
          <div className="sidebar-bottom">
            {footer || (showFooter ? (
              <>
                {footerLabel ? (
                  <p className="sidebar-bottom-label sidebar-copy">{footerLabel}</p>
                ) : null}
                <div className="sidebar-document">
                  {footerIcon ? (
                    <span className="sidebar-document-icon" aria-hidden="true">
                      {footerIcon}
                    </span>
                  ) : null}
                  <span className="sidebar-document-text sidebar-copy">
                    <strong title={footerTitle}>{footerTitle}</strong>
                    {footerMeta ? <small>{footerMeta}</small> : null}
                  </span>
                  {footerAction ? <span className="doc-status" aria-hidden="true" /> : null}
                </div>
                {footerNote ? (
                  <p className="sidebar-bottom-note sidebar-copy">{footerNote}</p>
                ) : null}
              </>
            ) : null)}

            {account ? (
              <div className="sidebar-account-wrap">
                <button
                  type="button"
                  className={`sidebar-account${accountOpen ? ' is-open' : ''}`}
                  aria-expanded={accountOpen}
                  aria-controls="account-menu"
                  title={account.name ? `${account.name} — account` : 'Account'}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (accountOpen) setAccountOpen(false)
                    else openAccountMenu(event.currentTarget)
                  }}
                >
                  <span className="sidebar-account-initials" aria-hidden="true">
                    {account.initials || '?'}
                  </span>
                  <span className="sidebar-account-text">
                    <strong title={account.email || account.name}>{account.name || 'Account'}</strong>
                    {account.email ? <small>{account.email}</small> : null}
                  </span>
                  <ChevronsUpDown size={13} className="sidebar-account-caret" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </aside>

      {/* The account's menu, in a portal: the sidebar is `overflow:hidden` and
          becomes a transformed containing block on a narrow screen, so a menu
          nested inside it would be clipped or land in the wrong place. The
          wrapper repeats the workspace class for the tokens only. */}
      {accountOpen && account && accountBox
        ? createPortal(
            <div className="docs-app dark cm-portal">
              <div
                className="account-menu"
                id="account-menu"
                role="group"
                aria-label="Account"
                style={accountBox}
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  className="account-menu-head"
                  autoFocus
                  onClick={() => chooseAccount('profile')}
                >
                  <span className="account-menu-initials" aria-hidden="true">
                    {account.initials || '?'}
                  </span>
                  <span className="account-menu-name">{account.name || 'Account'}</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>

                <div className="account-menu-rule" aria-hidden="true" />

                {ACCOUNT_MENU.map((entry) => (
                  <AccountRow key={entry.key} entry={entry} onChoose={chooseAccount} />
                ))}

                <div className="account-menu-rule" aria-hidden="true" />

                <AccountRow entry={ACCOUNT_HELP} onChoose={chooseAccount} />
                <button
                  type="button"
                  className="account-menu-item is-out"
                  onClick={() => {
                    setAccountOpen(false)
                    account.onSignOut?.()
                  }}
                >
                  <LogOut size={15} aria-hidden="true" />
                  <span>Log out</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
