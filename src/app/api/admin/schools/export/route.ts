import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { requireAdminFromRequest } from '@/lib/admin'
import ExcelJS from 'exceljs'

function db() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

export async function GET(request: NextRequest) {
  if (!await requireAdminFromRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
  }

  const supabase = db()
  const format = request.nextUrl.searchParams.get('format') ?? 'xlsx'

  // Fetch all assigned children with school, SW, and member info
  const { data: rows } = await supabase
    .from('assignment_children')
    .select(`
      children (
        id,
        families (
          schools ( id, name, code, districts ( name ) ),
          social_workers ( name, email, phone )
        )
      ),
      assignments (
        jwl_members ( name, email )
      )
    `)

  if (!rows) return NextResponse.json({ error: 'No data' }, { status: 404 })

  // Build school map: schoolId → { school info, sw, members set }
  type SchoolEntry = {
    schoolName: string
    schoolCode: string
    districtName: string
    sw: { name: string; email: string; phone: string } | null
    members: Map<string, { name: string; email: string; count: number }>
  }

  const schoolMap = new Map<string, SchoolEntry>()

  for (const row of rows) {
    const child = row.children as any
    const assignment = row.assignments as any
    if (!child || !assignment) continue

    const fam = child.families as any
    if (!fam) continue

    const school = fam.schools as any
    const sw = fam.social_workers as any
    const member = assignment.jwl_members as any

    if (!school || !member) continue

    const schoolId = school.id
    if (!schoolMap.has(schoolId)) {
      schoolMap.set(schoolId, {
        schoolName: school.name ?? '',
        schoolCode: school.code ?? '',
        districtName: school.districts?.name ?? '',
        sw: sw ? { name: sw.name ?? '', email: sw.email ?? '', phone: sw.phone ?? '' } : null,
        members: new Map(),
      })
    }

    const entry = schoolMap.get(schoolId)!
    const memberKey = member.email ?? member.name
    if (entry.members.has(memberKey)) {
      entry.members.get(memberKey)!.count++
    } else {
      entry.members.set(memberKey, { name: member.name ?? '', email: member.email ?? '', count: 1 })
    }
  }

  // Sort schools alphabetically
  const schools = Array.from(schoolMap.values()).sort((a, b) =>
    a.schoolName.localeCompare(b.schoolName)
  )

  const csvEscape = (v: string | number) => {
    const s = String(v)
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s
  }

  if (format === 'csv') {
    const lines: string[] = ['School Code,School,District,Social Worker,SW Email,SW Phone,JWL Member,Member Email,Children Assigned']
    for (const school of schools) {
      const sw = school.sw
      const members = Array.from(school.members.values()).sort((a, b) => a.name.localeCompare(b.name))
      if (members.length === 0) {
        // School has no assigned children — still list it with SW info
        lines.push([
          csvEscape(school.schoolCode),
          csvEscape(school.schoolName),
          csvEscape(school.districtName),
          csvEscape(sw?.name ?? '—'),
          csvEscape(sw?.email ?? ''),
          csvEscape(sw?.phone ?? ''),
          '', '', '',
        ].join(','))
      } else {
        for (const m of members) {
          lines.push([
            csvEscape(school.schoolCode),
            csvEscape(school.schoolName),
            csvEscape(school.districtName),
            csvEscape(sw?.name ?? '—'),
            csvEscape(sw?.email ?? ''),
            csvEscape(sw?.phone ?? ''),
            csvEscape(m.name),
            csvEscape(m.email),
            m.count,
          ].join(','))
        }
      }
    }
    return new NextResponse(lines.join('\n'), {
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': 'attachment; filename="schools_contacts.csv"',
      },
    })
  }

  // Excel
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Schools & Contacts')

  sheet.columns = [
    { key: 'school_code',   width: 12 },
    { key: 'school',        width: 32 },
    { key: 'district',      width: 20 },
    { key: 'sw_name',       width: 24 },
    { key: 'sw_email',      width: 30 },
    { key: 'sw_phone',      width: 16 },
    { key: 'member_name',   width: 24 },
    { key: 'member_email',  width: 30 },
    { key: 'children',      width: 10 },
  ]

  // Column header row
  const headerRow = sheet.addRow([
    'Code', 'School', 'District',
    'Social Worker', 'SW Email', 'SW Phone',
    'JWL Member', 'Member Email', '# Children',
  ])
  headerRow.font = { bold: true }
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B52C1' } }
  headerRow.getCell(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  for (let i = 1; i <= 9; i++) {
    headerRow.getCell(i).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    headerRow.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B52C1' } }
  }
  headerRow.height = 18

  for (const school of schools) {
    const sw = school.sw
    const members = Array.from(school.members.values()).sort((a, b) => a.name.localeCompare(b.name))
    const rowCount = Math.max(members.length, 1)
    const startRow = sheet.rowCount + 1

    if (members.length === 0) {
      const r = sheet.addRow([
        school.schoolCode, school.schoolName, school.districtName,
        sw?.name ?? '—', sw?.email ?? '', sw?.phone ?? '',
        '', '', '',
      ])
      r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } }
      r.getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } }
      r.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } }
    } else {
      for (let i = 0; i < members.length; i++) {
        const m = members[i]
        const r = sheet.addRow([
          i === 0 ? school.schoolCode : '',
          i === 0 ? school.schoolName : '',
          i === 0 ? school.districtName : '',
          i === 0 ? (sw?.name ?? '—') : '',
          i === 0 ? (sw?.email ?? '') : '',
          i === 0 ? (sw?.phone ?? '') : '',
          m.name, m.email, m.count,
        ])
        // Shade school/SW columns for all rows in this school
        for (let col = 1; col <= 6; col++) {
          r.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } }
        }
      }
      // Merge school/SW cells vertically if multiple members
      if (rowCount > 1) {
        for (let col = 1; col <= 6; col++) {
          sheet.mergeCells(startRow, col, startRow + rowCount - 1, col)
          sheet.getCell(startRow, col).alignment = { vertical: 'top' }
        }
      }
    }

    // Blank spacer
    sheet.addRow([])
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new NextResponse(buffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="schools_contacts.xlsx"',
    },
  })
}
