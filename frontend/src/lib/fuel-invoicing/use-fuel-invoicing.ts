import { useState } from 'react'
import { createLog } from '../log-api'
import { extractFieldsFromRects } from './pdf-extractor'
import { buildFilename } from './filename'
import { fetchFuelInvoiceCustomerMappings } from './customer-mappings-api'
import {
  SAGE_ENTITIES,
  assertNotInvoiced,
  createAttachment,
  createBill,
  createInvoice,
  resolveInvoiceCustomer,
} from './sage-api'
import { validateDeliveredLitres } from './litres'
import type { SageEntityId } from './sage-api'
import type { ExtractedFields } from './types'

export function useFuelInvoicing(sageToken: string) {
  const [fields, setFields] = useState<ExtractedFields | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [base64, setBase64] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitMsg, setSubmitMsg] = useState<string | null>(null)
  const [includeLitres, setIncludeLitres] = useState(false)
  const [entityId, setEntityId] = useState<SageEntityId>('A210')
  // Off: NSP bill to Gen7 LP plus the invoice to the site.
  // On: only the Gen7 LP invoice to the site, as NSP is no longer involved.
  const [newProcess, setNewProcess] = useState(false)

  const handleFileUpload = async (uploadedFile: File) => {
    setFields(null)
    setBase64(null)
    setFile(uploadedFile)
    setError(null)
    setSubmitMsg(null)
    try {
      const buffer = await uploadedFile.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      let binary = ''
      for (let i = 0; i < bytes.byteLength; i++)
        binary += String.fromCharCode(bytes[i])
      setBase64(btoa(binary))
      const values = await extractFieldsFromRects(uploadedFile)
      console.log('freightTotal:', values.freightTotal)
      console.log('surcharges:', values.surcharges)
      setFields(values)
    } catch (err) {
      setError('Failed to parse PDF.')
      console.error('PDF parse error:', err)
    }
  }

  const handleSubmitToAzure = async () => {
    if (!file || !base64) return
    setSubmitting(true)
    setSubmitMsg(null)
    try {
      const filename = buildFilename(fields, newProcess)
      const extension = file.name.includes('.')
        ? file.name.split('.').pop()!
        : 'pdf'

      if (!fields) throw new Error('No invoice data extracted from the PDF.')
      // Validate before any Sage writes, including the attachment and AP bill.
      if (includeLitres) validateDeliveredLitres(fields)
      const mappings = await fetchFuelInvoiceCustomerMappings()
      const customer = resolveInvoiceCustomer(fields.shipTo, mappings)

      // Before any write, so a repeat leaves nothing behind in Intacct.
      await assertNotInvoiced(fields, customer.siteName, sageToken, entityId)

      // ── Step 1: create attachment in Sage Intacct ──────────────────────────
      const attachmentKey = await createAttachment(
        base64,
        filename,
        extension,
        sageToken,
      )

      // ── Step 2: create accounts-payable bill (old process only) ────────────
      if (!newProcess) {
        await createBill(
          fields,
          attachmentKey,
          sageToken,
          customer.siteName,
          entityId,
        )
      }

      // ── Step 3: create accounts-receivable invoice ───────────────────────
      const invoiceKey = await createInvoice(fields, attachmentKey, sageToken, {
        includeLitres,
        customer,
        entityId,
        newProcess,
      })
      void invoiceKey

      void createLog({
        app: 'fuel.fuelInvoicing',
        action: 'create',
        entityId: fields.invoiceNumber ?? file.name,
        entitySnapshot: {
          intacctEntity: entityId,
          process: newProcess ? 'new' : 'old',
          invoiceNumber: fields.invoiceNumber,
          billDate: fields.billDate,
          customer: fields.customer,
          totalInvoiceToRemit: fields.totalInvoiceToRemit,
        },
      })
      setSubmitMsg(`Submitted to ${SAGE_ENTITIES[entityId]} successfully.`)
      setFile(null)
      setBase64(null)
      setFields(null)
      const input = document.getElementById(
        'pdf-upload-input',
      ) as HTMLInputElement | null
      if (input) input.value = ''
    } catch (err) {
      setSubmitMsg(
        err instanceof Error
          ? err.message
          : 'Submission failed. Please try again.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (f) handleFileUpload(f)
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragActive(false)
    const f = e.dataTransfer.files[0] as File | undefined
    if (f && f.type === 'application/pdf') {
      handleFileUpload(f)
    } else {
      setError('Please upload a PDF file')
    }
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragActive(true)
  }

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragActive(false)
  }

  return {
    fields,
    error,
    dragActive,
    base64,
    file,
    submitting,
    submitMsg,
    includeLitres,
    setIncludeLitres,
    entityId,
    setEntityId,
    newProcess,
    setNewProcess,
    handleSubmitToAzure,
    handleInputChange,
    handleDrop,
    handleDragOver,
    handleDragLeave,
  }
}
