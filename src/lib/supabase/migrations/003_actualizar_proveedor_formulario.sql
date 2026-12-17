-- 003: Permitir que un proveedor existente actualice su información desde el formulario público
-- sin abrir UPDATE público en la tabla proveedores (evita el error RLS 42501).
-- La función se ejecuta con privilegios del dueño (SECURITY DEFINER), solo actualiza el proveedor
-- que coincide con el número de identificación, nunca cambia el id ni los campos de aprobación,
-- y deja el registro en estado 'pendiente' para revisión de Cumplimiento.

CREATE OR REPLACE FUNCTION public.actualizar_proveedor_formulario(
  p_numero_identificacion TEXT,
  p_datos JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_numero TEXT := btrim(coalesce(p_numero_identificacion, ''));
  v_id UUID;
  v_count INT;
  v_set TEXT;
  v_tipo_contraparte TEXT;
BEGIN
  IF v_numero = '' THEN
    RAISE EXCEPTION 'numero_identificacion es requerido';
  END IF;

  -- 1. Coincidencia exacta (restricción UNIQUE)
  SELECT id INTO v_id FROM proveedores WHERE numero_identificacion = v_numero LIMIT 1;

  -- 2. Coincidencia normalizada (sin espacios ni puntos) solo si es única
  IF v_id IS NULL THEN
    SELECT count(*), min(id::text)::uuid INTO v_count, v_id
    FROM proveedores
    WHERE regexp_replace(numero_identificacion, '[\s.]', '', 'g') = regexp_replace(v_numero, '[\s.]', '', 'g');
    IF v_count <> 1 THEN
      RETURN NULL;
    END IF;
  END IF;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Construir SET solo con las columnas enviadas, excluyendo id, identificación y campos de aprobación
  SELECT string_agg(format('%I = r.%I', c.column_name, c.column_name), ', ')
    INTO v_set
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'proveedores'
    AND p_datos ? c.column_name
    AND c.column_name NOT IN (
      'id', 'created_at', 'updated_at', 'numero_identificacion', 'tipo_solicitud',
      'fecha_aprobacion', 'fecha_vigencia', 'motivo_rechazo', 'aprobado_por', 'fecha_decision'
    )
    AND c.column_name NOT LIKE 'estado%'
    AND c.column_name NOT ILIKE '%sap%';

  IF v_set IS NOT NULL THEN
    EXECUTE format(
      'UPDATE proveedores p SET %s FROM jsonb_populate_record(NULL::proveedores, $1) r WHERE p.id = $2',
      v_set
    ) USING p_datos, v_id;
  END IF;

  SELECT tipo_contraparte INTO v_tipo_contraparte FROM proveedores WHERE id = v_id;

  UPDATE proveedores
  SET estado = 'pendiente',
      tipo_solicitud = CASE
        WHEN v_tipo_contraparte = 'extranjero' OR coalesce(p_datos->>'tipo_solicitud', '') ILIKE '%extranjero%'
          THEN 'Actualización Extranjero'
        ELSE 'Actualización'
      END,
      fecha_diligenciamiento = now()
  WHERE id = v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.actualizar_proveedor_formulario(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.actualizar_proveedor_formulario(TEXT, JSONB) TO anon, authenticated;
