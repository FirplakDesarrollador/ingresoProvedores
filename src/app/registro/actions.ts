'use server'

import { createClient } from '@/lib/supabase/server'
import { createBusinessPartner, SapProveedorData } from '@/lib/sap'

export interface ProveedorFormData {
    // Tipo
    tipo_solicitud: string
    tipo_contraparte: 'persona_natural' | 'persona_juridica' | 'empleado' | 'extranjero' | 'contado'
    area_solicitante?: string

    // Persona Natural
    tipo_documento?: string
    numero_identificacion?: string
    primer_apellido?: string
    segundo_apellido?: string
    primer_nombre?: string
    segundo_nombre?: string
    fecha_expedicion?: string
    lugar_expedicion?: string
    fecha_nacimiento?: string
    lugar_nacimiento?: string
    direccion?: string
    pais?: string
    departamento?: string
    ciudad?: string
    telefono1_codigo?: string
    telefono1_numero?: string
    celular?: string
    email?: string
    profesion?: string

    // PEP
    es_pep?: boolean
    tiene_vinculo_pep?: boolean
    administra_recursos_publicos?: boolean
    tiene_reconocimiento_publico?: boolean
    tiene_grado_poder_publico?: boolean

    // Persona Jurídica
    razon_social?: string
    tipo_sociedad?: string
    origen_capital?: string
    codigo_ciiu?: string
    correo_facturacion?: string

    // Representante Legal
    rep_legal_primer_nombre?: string
    rep_legal_segundo_nombre?: string
    rep_legal_primer_apellido?: string
    rep_legal_segundo_apellido?: string
    rep_legal_tipo_documento?: string
    rep_legal_numero_identificacion?: string

    // Financiera
    total_activos?: number
    total_pasivos?: number
    total_patrimonio?: number
    ingresos_mensuales?: number
    egresos_mensuales?: number
    otros_ingresos_mensuales?: number
    concepto_otros_ingresos?: string
    posee_activos_virtuales?: boolean
    fecha_corte_info_financiera?: string

    // Bancaria
    tipo_cuenta?: string
    entidad_bancaria?: string
    numero_cuenta?: string

    // Operaciones internacionales
    tipo_transacciones?: string[]

    // Aceptación
    acepta_terminos?: boolean
    detalle_origen_fondos?: string

    // Nuevos campos representate legal y cumplimiento
    rep_legal_nombre_completo?: string
    rep_legal_es_pep?: string
    tiene_sanciones_lavado?: string

    // Internacional y SST
    realiza_operaciones_internacionales?: any // boolean or string "Sí"/"No"
    tiene_evaluacion_sst?: any // boolean or string "Sí"/"No"

    // Nuevos campos para extranjeros
    pagina_web?: string
    rep_legal_lugar_expedicion?: string
    rep_legal_telefono?: string
    rep_legal_email?: string
    swift_code?: string
    aba_code?: string
    persona_contacto?: string
}

export async function submitProveedorForm(data: ProveedorFormData) {
    console.log('Iniciando submitProveedorForm con:', JSON.stringify(data).substring(0, 100) + '...')
    try {
        const supabase = await createClient()

        // Convertir campos Sí/No a booleanos para la base de datos
        const processedData = { ...data }
        const siNoColumns = [
            'realiza_operaciones_internacionales', 
            'tiene_evaluacion_sst',
            'rep_legal_es_pep',
            'tiene_sanciones_lavado',
            'administra_recursos_publicos',
            'tiene_grado_poder_publico',
            'tiene_vinculo_pep',
            'es_pep',
            'tiene_reconocimiento_publico'
        ]

        siNoColumns.forEach(col => {
            if (processedData[col as keyof ProveedorFormData] === 'Sí') {
                (processedData as any)[col] = true
            } else if (processedData[col as keyof ProveedorFormData] === 'No') {
                (processedData as any)[col] = false
            } else if (processedData[col as keyof ProveedorFormData] === undefined) {
                 (processedData as any)[col] = false
            }
        })

        // Asegurar que campos numéricos vacíos sean null
        const numericFields = ['total_activos', 'total_pasivos', 'total_patrimonio', 'ingresos_mensuales', 'egresos_mensuales', 'otros_ingresos_mensuales']
        numericFields.forEach(field => {
            if ((processedData as any)[field] === '' || (processedData as any)[field] === undefined) {
                (processedData as any)[field] = null
            } else {
                // Forzar conversión a número
                const val = Number((processedData as any)[field])
                if (!isNaN(val)) {
                    (processedData as any)[field] = val
                }
            }
        })

        // Generar UUID en el servidor para no depender de .select() después del insert.
        // RLS bloquea SELECT para usuarios no autenticados, lo que causaba que el insert
        // se guardara exitosamente pero el .select().single() fallara, mostrando un error
        // falso al usuario. Al reintentar, el segundo insert fallaba con error 23505 (duplicado).
        // Campos vacíos ('') se guardan como null para no romper columnas de fecha/número
        Object.keys(processedData).forEach(key => {
            if ((processedData as any)[key] === '') {
                (processedData as any)[key] = null
            }
        })

        const numeroIdentificacion = (processedData.numero_identificacion || '').trim()
        if (numeroIdentificacion) {
            processedData.numero_identificacion = numeroIdentificacion
        }

        // Si el proveedor ya existe (mismo NIT/cédula), se actualiza su información sin cambiar su id.
        // Se hace con la función SECURITY DEFINER actualizar_proveedor_formulario para no abrir
        // UPDATE público en la tabla (antes el upsert fallaba con RLS 42501 para proveedores existentes).
        const actualizarExistente = async (): Promise<{ id: string | null, error?: string }> => {
            if (!numeroIdentificacion) return { id: null }
            const { data: idExistente, error: rpcError } = await supabase.rpc('actualizar_proveedor_formulario', {
                p_numero_identificacion: numeroIdentificacion,
                p_datos: processedData
            })
            if (rpcError) {
                console.error('Error al actualizar proveedor existente:', rpcError)
                return { id: null, error: `DB Error: ${rpcError.message} (${rpcError.code})` }
            }
            return { id: (idExistente as string | null) || null }
        }

        let proveedorId: string
        let actualizado = false

        const existente = await actualizarExistente()
        if (existente.error) {
            return { success: false, error: existente.error }
        }

        if (existente.id) {
            proveedorId = existente.id
            actualizado = true
            console.log('Proveedor existente actualizado con éxito:', proveedorId)
        } else {
            // Proveedor nuevo: se genera el UUID en el servidor para no depender de .select() después del insert.
            proveedorId = crypto.randomUUID()
            const { error } = await supabase
                .from('proveedores')
                .insert({ id: proveedorId, ...processedData, estado: 'pendiente' })

            if (error) {
                // Si otro envío creó el registro al mismo tiempo (duplicado), se actualiza en su lugar
                if (error.code === '23505') {
                    const reintento = await actualizarExistente()
                    if (reintento.id) {
                        proveedorId = reintento.id
                        actualizado = true
                    } else {
                        console.error('Error al registrar proveedor (duplicado):', error, reintento.error)
                        return { success: false, error: reintento.error || `DB Error: ${error.message} (${error.code})` }
                    }
                } else {
                    console.error('Error al insertar proveedor:', error)
                    return { success: false, error: `DB Error: ${error.message} (${error.code})` }
                }
            } else {
                console.log('Proveedor registrado con éxito:', proveedorId)
            }
        }

        // Automatización para empleados y proveedores de contado: Enviar a SAP de inmediato y marcar como aprobado
        if (processedData.tipo_contraparte === 'empleado' || processedData.tipo_contraparte === 'contado') {
            try {
                console.log(`Intentando crear BP en SAP automáticamente para ${processedData.tipo_contraparte} ${proveedorId}...`)
                const sapResult = await createBusinessPartner({ id: proveedorId, ...processedData } as SapProveedorData)
                
                if (sapResult.success) {
                    await supabase
                        .from('proveedores')
                        .update({
                            estado: 'aprobado',
                            estado_contabilidad: 'aprobado',
                            fecha_decision: new Date().toISOString()
                        })
                        .eq('id', proveedorId)
                    console.log(`${processedData.tipo_contraparte} enviado a SAP y aprobado automáticamente.`)
                } else {
                    console.error(`El ${processedData.tipo_contraparte} falló su creación automática en SAP:`, sapResult.error)
                    // No detenemos el proceso, quedará pendiente para revisión manual si falla
                }
            } catch (sapError) {
                console.error(`Error en la integración automática con SAP para ${processedData.tipo_contraparte}:`, sapError)
            }
        }

        return { success: true, id: proveedorId, actualizado }
    } catch (e: any) {
        console.error('Excepción en submitProveedorForm:', e)
        return { success: false, error: e.message || 'Error desconocido en el servidor' }
    }
}

export async function uploadDocument(formData: FormData) {
    const proveedorId = formData.get('proveedorId') as string
    const tipoDocumento = formData.get('tipoDocumento') as string
    let nombreProveedor = formData.get('nombreProveedor') as string
    let numeroIdentificacion = formData.get('numeroIdentificacion') as string
    let tipoContraparte = formData.get('tipoContraparte') as string
    const file = formData.get('file') as File

    console.log(`Iniciando subida de ${tipoDocumento} para proveedor ${proveedorId}...`)
    
    if (!file || !proveedorId || !tipoDocumento) {
        console.error('Faltan datos en uploadDocument:', { hasFile: !!file, proveedorId, tipoDocumento })
        return { success: false, error: 'Faltan datos requeridos (archivo, ID o tipo)' }
    }

    try {
        const supabase = await createClient()

        // Convertir File a ArrayBuffer para mayor compatibilidad en entornos Node.js
        console.log(`Procesando archivo ${tipoDocumento} (${file.size} bytes)...`)
        let fileBuffer: ArrayBuffer
        try {
            fileBuffer = await file.arrayBuffer()
        } catch (err: any) {
            console.error('Error convirtiendo archivo a ArrayBuffer:', err)
            return { success: false, error: 'No se pudo procesar el archivo. Intente de nuevo.' }
        }

        const fileExtension = file.name?.includes('.') ? file.name.split('.').pop() : 'pdf'
        // Sanitizar el nombre del tipo de documento para la ruta
        const safeTipoDocumento = tipoDocumento.replace(/\s+/g, '_').toUpperCase()
        const filePath = `${proveedorId}/${safeTipoDocumento}_${Date.now()}.${fileExtension}`

        console.log(`Subiendo a Storage: ${filePath}...`)

        // Subir el archivo al bucket 'proveedores'
        const { data: uploadData, error: uploadError } = await supabase.storage
            .from('proveedores')
            .upload(filePath, fileBuffer, {
                contentType: file.type || 'application/pdf',
                upsert: true
            })

        if (uploadError) {
            console.error(`Error de Supabase Storage para ${tipoDocumento}:`, uploadError)
            return { success: false, error: `Error de almacenamiento: ${uploadError.message}` }
        }

        // Registrar en la base de datos
        console.log(`Registrando en base de datos: ${tipoDocumento}`)
        const { error: dbError } = await supabase
            .from('proveedor_documentos')
            .insert({
                proveedor_id: proveedorId,
                tipo_documento: tipoDocumento,
                nombre_archivo: file.name || `${tipoDocumento}.${fileExtension}`,
                file_path: filePath,
                file_size: file.size,
                mime_type: file.type || 'application/pdf'
            })

        if (dbError) {
            console.error(`Error registrando ${tipoDocumento} en proveedor_documentos:`, dbError)
            return { success: false, error: `El archivo se subió pero no se pudo registrar: ${dbError.message}` }
        }

        // Si es certificado bancario y es un empleado, lo enviamos al flujo de inmediato (como se enviaba antes)
        const isCertBancaria = tipoDocumento.includes('CERT BANCARI') || tipoDocumento.includes('BANK CERTIFICATION') || safeTipoDocumento.includes('CERT_BANCARI')
        if (isCertBancaria) {
            try {
                if ((!nombreProveedor || !numeroIdentificacion || !tipoContraparte) && proveedorId) {
                    const { data: provData } = await supabase
                        .from('proveedores')
                        .select('razon_social, primer_nombre, primer_apellido, numero_identificacion, tipo_contraparte')
                        .eq('id', proveedorId)
                        .maybeSingle()
                    if (provData) {
                        if (!nombreProveedor) {
                            nombreProveedor = provData.razon_social || `${provData.primer_nombre || ''} ${provData.primer_apellido || ''}`.trim()
                        }
                        if (!numeroIdentificacion && provData.numero_identificacion) {
                            numeroIdentificacion = provData.numero_identificacion
                        }
                        if (!tipoContraparte && provData.tipo_contraparte) {
                            tipoContraparte = provData.tipo_contraparte
                        }
                    }
                }

                // Los proveedores se envían solo cuando el Oficial de Cumplimiento los aprueba.
                // Los empleados sí se envían de inmediato al registrarse (como antes).
                const isEmpleado = tipoContraparte === 'empleado'
                if (isEmpleado) {
                    console.log(`Enviando certificado bancario (EMPLEADO) al flujo automáticamente para ${nombreProveedor} (${numeroIdentificacion || 'Sin ID'})...`)
                    const { data: publicUrlData } = supabase.storage.from('proveedores').getPublicUrl(filePath)
                    const archivoUrl = publicUrlData?.publicUrl || `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/proveedores/${filePath}`
                    const finalFileName = `Certificado_Bancario_EMPLEADO_${(nombreProveedor || 'Empleado').replace(/\s+/g, '_')}.${fileExtension}`
                    const base64 = Buffer.from(fileBuffer).toString('base64')
                    await sendBankCertificateFlow(nombreProveedor || 'Empleado', finalFileName, archivoUrl, base64, numeroIdentificacion, 'empleado')
                    console.log('Certificado bancario de empleado enviado al flujo exitosamente.')
                }
            } catch (flowError) {
                console.error('Error al enviar el certificado bancario al flujo:', flowError)
            }
        }

        console.log(`Documento ${tipoDocumento} subido y registrado con éxito`)
        return { success: true, path: filePath }
    } catch (e: any) {
        console.error(`Excepción crítica en uploadDocument (${tipoDocumento}):`, e)
        return { success: false, error: e.message || 'Error inesperado al subir archivo' }
    }
}

export async function getActividadesEconomicas() {
    try {
        const fs = await import('fs');
        const path = await import('path');
        const filePath = path.join(process.cwd(), 'src', 'lib', 'actividades_sap.json');
        
        if (fs.existsSync(filePath)) {
            const fileData = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(fileData);
            // SAP fields: Code, Descripcion
            return { success: true, data: parsed };
        }
        
        return { success: true, data: [] };
    } catch (e) {
        console.error('Error al obtener actividades económicas de JSON:', e);
        return { success: false, data: [] };
    }
}

export async function getMunicipiosSap() {
    try {
        const fs = await import('fs');
        const path = await import('path');
        const filePath = path.join(process.cwd(), 'src', 'lib', 'municipios_sap.json');
        
        if (fs.existsSync(filePath)) {
            const fileData = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(fileData);
            // SAP fields: Code, Name, U_NomDepartamento, U_NomMunicipio
            return { success: true, data: parsed };
        }
        
        return { success: true, data: [] };
    } catch (e) {
        console.error('Error al obtener municipios de JSON:', e);
        return { success: false, data: [] };
    }
}

export async function getBancosSap() {
    try {
        const fs = await import('fs');
        const path = await import('path');
        const filePath = path.join(process.cwd(), 'src', 'lib', 'bancos_sap.json');
        
        if (fs.existsSync(filePath)) {
            const fileData = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(fileData);
            return { success: true, data: parsed };
        }
        
        return { success: true, data: [] };
    } catch (e) {
        console.error('Error al obtener bancos de JSON:', e);
        return { success: false, data: [] };
    }
}

async function sendNotificationEmail(nombreProveedor: string) {
    const flowUrl = process.env.FLOW_URL
    
    if (!flowUrl || flowUrl.includes('prod-XX.region.logic.azure.com')) {
        console.warn('FLOW_URL no configurado o es el valor por defecto. Saltando envío de email.')
        return
    }

    const payload = {
        titulo: `Se ha creado un nuevo proveedor (${nombreProveedor})`,
        contenido: "Ingresa a la plataforma (https://ingreso-provedores.vercel.app/login) y aprueba tus proveedores pendientes."
    }

    try {
        const response = await fetch(flowUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        })

        if (!response.ok) {
            const errorText = await response.text()
            throw new Error(`Error en el flow (${response.status}): ${errorText}`)
        }

        console.log('Email de notificación enviado con éxito')
    } catch (error) {
        console.error('Error al llamar al flow de notificación:', error)
        throw error
    }
}

const DEFAULT_FLOW_CERTIFICADO_URL = 'https://8c18912a4169ec67aa9b39bdfb7cc3.10.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/00/workflows/c159bf38d23f4ca7bf38dfece31fc064/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=m85rJk83hYTrBICvjA4Mt6eScBIVh1z_PAqo651q5wk'

export async function sendBankCertificateFlow(
    nombreProveedor: string,
    fileName: string,
    archivoUrl: string,
    fileBase64?: string,
    numeroIdentificacion?: string,
    tipoContraparte?: string
) {
    const flowUrl = process.env.FLOW_CERTIFICADO_BANCARIO_URL || DEFAULT_FLOW_CERTIFICADO_URL
    
    if (!flowUrl) {
        console.warn('FLOW_CERTIFICADO_BANCARIO_URL no configurado. Saltando envío de certificado.')
        return
    }

    const isEmpleado = tipoContraparte === 'empleado'
    const tipoEtiqueta = isEmpleado ? 'EMPLEADO' : 'PROVEEDOR'
    const docStr = numeroIdentificacion ? String(numeroIdentificacion).trim() : ''
    const docIdentificador = docStr ? ` - ${docStr}` : ''

    const payload: any = {
        titulo: `[${tipoEtiqueta}] Certificado Bancario - ${nombreProveedor}${docIdentificador}`,
        contenido: `Se ha adjuntado un nuevo certificado bancario de ${isEmpleado ? 'un empleado' : 'un proveedor'} para tu revisión.`,
        nombreArchivo: fileName,
        archivoUrl: archivoUrl,
        pdf: fileBase64 || '',
        numeroIdentificacion: docStr,
        nit: docStr,
        tipo: tipoEtiqueta,
        tipoContraparte: tipoContraparte || (isEmpleado ? 'empleado' : 'proveedor'),
        tipoPersona: tipoEtiqueta,
        esEmpleado: isEmpleado
    }

    try {
        const response = await fetch(flowUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        })

        if (!response.ok) {
            const errorText = await response.text()
            throw new Error(`Error en el flow de certificado (${response.status}): ${errorText}`)
        }

        console.log(`Flujo de certificado bancario (${tipoEtiqueta}) enviado con éxito`)
    } catch (error) {
        console.error('Error al llamar al flow de certificado:', error)
        throw error
    }
}

export async function getPaises() {
    try {
        const supabase = await createClient()
        const { data, error } = await supabase
            .from('paises')
            .select('codigo, pais')
            .order('pais')
        
        if (error) {
            console.error('Error fetching paises:', error)
            return []
        }
        return data as { codigo: string; pais: string }[]
    } catch (e) {
        console.error('Error in getPaises:', e)
        return []
    }
}
