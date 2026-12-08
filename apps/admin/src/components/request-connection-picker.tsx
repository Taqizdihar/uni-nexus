import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search, X } from 'lucide-react';
import { hasPermission } from '@uni-nexus/shared';
import { api, body, message, type Envelope, type Page, type Row } from '../lib/api';
import { useAuth } from '../lib/auth';
import { recordName } from '../lib/format';
import './request-connection-picker.css';

export const requestConnections = {
  customer_id: 'customers',
  existing_product_id: 'products',
  preferred_material_id: 'materials',
} as const;

type Connection = (typeof requestConnections)[keyof typeof requestConnections];
export type RequestConnectionValue = string | { name: string };

const connections = {
  customers: { noun: 'pelanggan', nameKey: 'full_name', maxName: 150, permission: 'sales' },
  products: { noun: 'produk', nameKey: 'name', maxName: 180, permission: 'sales' },
  materials: { noun: 'material', nameKey: 'name', maxName: 120, permission: 'production' },
} as const;

function connectionDetails(connection: Connection, row: Row) {
  const details =
    connection === 'materials'
      ? [row.material_type, row.manufacturer]
      : connection === 'customers'
        ? [row.customer_code, row.phone || row.email]
        : [row.product_code];
  return details.filter(Boolean).join(' · ');
}

function CreateMaterial({
  workspace,
  initialName,
  onClose,
  onCreate,
}: {
  workspace: string;
  initialName: string;
  onClose: () => void;
  onCreate: (row: Row) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(initialName);
  const [detail, setDetail] = useState('');
  const valid = name.trim().length > 0 && detail.trim().length > 0;
  const create = useMutation({
    mutationFn: async () => {
      return (
        await api<Envelope<Row>>('/materials', {
          workspace,
          method: 'POST',
          body: body({ name: name.trim(), material_type: detail.trim() }),
        })
      ).data;
    },
    onSuccess: onCreate,
  });

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="modal request-connection-dialog"
      aria-labelledby="create-request-connection-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!create.isPending) onClose();
      }}
    >
      <h2 id="create-request-connection-title">Buat material</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (valid && !create.isPending) create.mutate();
        }}
      >
        <label className="field">
          <span>Nama material</span>
          <input
            required
            maxLength={connections.materials.maxName}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Jenis material</span>
          <input
            required
            maxLength={60}
            placeholder="Contoh PLA atau PETG"
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
          />
        </label>
        {create.isError && (
          <p className="field-error" role="alert">
            {message(create.error)}
          </p>
        )}
        <div className="form-actions">
          <button
            type="button"
            className="button secondary"
            onClick={onClose}
            disabled={create.isPending}
          >
            Batal
          </button>
          <button className="button primary" disabled={!valid || create.isPending}>
            {create.isPending ? 'Menyimpan…' : 'Simpan dan Pilih'}
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

export function RequestConnectionPicker({
  id,
  connection,
  value,
  required,
  invalid,
  inputRef,
  onBlur,
  onChange,
}: {
  id: string;
  connection: Connection;
  value: RequestConnectionValue;
  required?: boolean;
  invalid: boolean;
  inputRef: (element: HTMLInputElement | null) => void;
  onBlur: () => void;
  onChange: (value: RequestConnectionValue) => void;
}) {
  const { workspace } = useAuth();
  const workspaceId = workspace!.id;
  const config = connections[connection];
  const inlineCreation = connection !== 'materials';
  const canCreateMaterial = !inlineCreation && hasPermission(workspace!.role, config.permission);
  const selectedId = typeof value === 'string' ? value : '';
  const draft = typeof value === 'object' ? value : undefined;
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [active, setActive] = useState(-1);
  const [createName, setCreateName] = useState<string>();
  const term = search.trim().slice(0, 150);
  const showResults = open && (!inlineCreation || !!term);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(term), 180);
    return () => window.clearTimeout(timer);
  }, [term]);

  const params = new URLSearchParams({
    pageSize: '25',
    sort: config.nameKey,
    direction: 'asc',
    search: debouncedSearch,
  });
  if (connection === 'materials') params.set('is_active', 'true');
  const query = useQuery({
    queryKey: ['options', workspaceId, connection, params.toString()],
    enabled: showResults && term === debouncedSearch,
    queryFn: ({ signal }) =>
      api<Page>(`/${connection}?${params}`, { workspace: workspaceId, signal }),
    staleTime: 60_000,
  });
  const ready = showResults && term === debouncedSearch && query.isSuccess;
  const options = ready ? query.data.data : [];
  const createOption = ready && canCreateMaterial && !!term;
  const selectedInList = query.data?.data.find((item) => item.id === selectedId);
  const selected = useQuery({
    queryKey: ['record', workspaceId, connection, selectedId],
    enabled: !!selectedId && !selectedInList,
    queryFn: async () =>
      (await api<Envelope<Row>>(`/${connection}/${selectedId}`, { workspace: workspaceId })).data,
    staleTime: 60_000,
  });
  const row = selectedInList ?? selected.data;
  const selectedName =
    draft?.name ?? (row ? recordName(row) : selectedId ? `Catatan #${selectedId}` : '');
  const selectedDetails = row && connectionDetails(connection, row);
  const listId = id + '-options';
  const optionCount = options.length + Number(createOption);
  const optionId = (index: number) => listId + '-' + index;

  function closeOptions() {
    setOpen(false);
    setSearch('');
    setActive(-1);
  }

  function choose(option: Row) {
    client.setQueryData(['record', workspaceId, connection, option.id], option);
    onChange(option.id);
    closeOptions();
  }

  function startCreate() {
    setCreateName(search.trim());
    closeOptions();
  }

  function addDraft() {
    if (!term) return;
    onChange({ name: search.trim() });
    closeOptions();
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      closeOptions();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (!optionCount) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index =
        active < 0 ? (step > 0 ? 0 : optionCount - 1) : (active + step + optionCount) % optionCount;
      setActive(index);
      document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (options[active]) choose(options[active]);
      else if (createOption && active === options.length) startCreate();
      else if (inlineCreation && term) addDraft();
    }
  }

  return (
    <>
      <div
        className="request-connection"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            closeOptions();
            onBlur();
          }
        }}
      >
        <div className="request-connection-entry">
          <div className="request-connection-input">
            <Search size={16} aria-hidden />
            <input
              id={id}
              ref={(element) => {
                input.current = element;
                inputRef(element);
              }}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showResults}
              aria-controls={showResults ? listId : undefined}
              aria-activedescendant={
                showResults && active >= 0 && active < optionCount ? optionId(active) : undefined
              }
              aria-required={required}
              aria-invalid={invalid}
              autoComplete="off"
              placeholder={inlineCreation ? `Ketik nama ${config.noun}…` : 'Cari material…'}
              maxLength={config.maxName}
              value={open ? search : selectedName}
              onKeyDown={handleKey}
              onFocus={(event) => {
                if (value) event.currentTarget.select();
                else setOpen(true);
              }}
              onClick={() => setOpen(true)}
              onChange={(event) => {
                setSearch(event.target.value);
                setActive(-1);
                setOpen(true);
              }}
            />
            {value && (
              <button
                type="button"
                className="icon-button"
                aria-label={`Kosongkan ${config.noun}`}
                onClick={() => {
                  onChange('');
                  input.current?.focus();
                  closeOptions();
                }}
              >
                <X size={16} aria-hidden />
              </button>
            )}
          </div>
          {inlineCreation && (
            <button
              type="button"
              className="button secondary small request-connection-add"
              disabled={!open || !term}
              onClick={() => {
                input.current?.focus();
                addDraft();
              }}
            >
              <Plus size={16} aria-hidden />
              {connection === 'customers' ? 'Tambah Pelanggan Baru' : 'Tambah Produk Baru'}
            </button>
          )}
        </div>
        {!open && draft && <small role="status">Akan dibuat saat permintaan disimpan.</small>}
        {!open && selectedDetails && <small>{selectedDetails}</small>}
        {showResults && (
          <div className="request-connection-results">
            <ul id={listId} role="listbox" aria-label={`Hasil pencarian ${config.noun}`}>
              {options.map((option, index) => (
                <li
                  key={option.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={option.id === selectedId}
                  data-active={index === active}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                >
                  <span>
                    <strong>{recordName(option)}</strong>
                    <small>{connectionDetails(connection, option)}</small>
                  </span>
                  {option.id === selectedId && <Check size={16} aria-hidden />}
                </li>
              ))}
              {createOption && (
                <li
                  id={optionId(options.length)}
                  role="option"
                  aria-selected={false}
                  className="request-connection-create"
                  data-active={active === options.length}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={startCreate}
                >
                  <Plus size={16} aria-hidden />
                  <span>
                    Buat {config.noun} “{search.trim()}”
                  </span>
                </li>
              )}
            </ul>
            {term === debouncedSearch && query.isError ? (
              <div className="request-connection-status" role="alert">
                {message(query.error)}{' '}
                <button
                  type="button"
                  className="button secondary small"
                  onClick={() => void query.refetch()}
                >
                  Coba lagi
                </button>
              </div>
            ) : !ready || options.length === 0 || query.data.meta.total > options.length ? (
              <p className="request-connection-status" role="status">
                {!ready
                  ? 'Mencari…'
                  : options.length === 0
                    ? 'Tidak ada hasil yang cocok.'
                    : 'Ketik lebih spesifik untuk mempersempit hasil.'}
              </p>
            ) : null}
          </div>
        )}
      </div>
      {createName && (
        <CreateMaterial
          workspace={workspaceId}
          initialName={createName}
          onClose={() => setCreateName(undefined)}
          onCreate={(created) => {
            choose(created);
            setCreateName(undefined);
            void client.invalidateQueries({ queryKey: ['options', workspaceId, connection] });
            void client.invalidateQueries({ queryKey: ['records', workspaceId, connection] });
          }}
        />
      )}
    </>
  );
}
