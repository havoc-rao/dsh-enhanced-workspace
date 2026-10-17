import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { resolve } from 'node:path'

/** Compile against the producer's actual source exports, without runtime-importing
 * its plugin. Check diagnostics at the contract boundary only: the sibling repo
 * uses different compiler settings and has unrelated exactOptionalPropertyTypes
 * errors when compiled under this consumer's settings. No copied API fixture. */
describe('better-sidebar actual public explorer contract', () => {
  it('accepts consumer props, picker and fsTrees envelope without coercion', () => {
    const boundary = resolve('tests/__explorer_contract_boundary__.ts')
    const text = `
      import type { FileExplorerRenderProps, FileExplorerSource } from '../../DSH-better-sidebar/src/client/file-explorer.tsx'
      import type { ExplorerProps, ExplorerService } from '../src/client/command-palette/SidebarFileTree.tsx'
      declare const consumer: ExplorerProps
      const producerProps: FileExplorerRenderProps = consumer
      const producerSource: FileExplorerSource = consumer.source
      declare const consumerResult: Awaited<ReturnType<ExplorerProps['source']['fsTrees']>>
      const producerResult: Awaited<ReturnType<FileExplorerSource['fsTrees']>> = consumerResult
      declare const render: (props: FileExplorerRenderProps) => ReturnType<ExplorerService['renderFileExplorer']>
      const consumerRender: ExplorerService['renderFileExplorer'] = render
      // A bare array must remain invalid even when all row fields match.
      // @ts-expect-error fsTrees returns an object with levels, never a bare array
      const invalid: Awaited<ReturnType<FileExplorerSource['fsTrees']>> = consumerResult.levels
    `
    const config = ts.readConfigFile(resolve('tsconfig.json'), ts.sys.readFile)
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd())
    const host = ts.createCompilerHost(parsed.options)
    const readFile = host.readFile.bind(host); const fileExists = host.fileExists.bind(host)
    host.readFile = path => path === boundary ? text : readFile(path)
    host.fileExists = path => path === boundary || fileExists(path)
    const program = ts.createProgram([boundary], parsed.options, host)
    const diagnostics = ts.getPreEmitDiagnostics(program).filter(item => !item.file || resolve(item.file.fileName) === boundary)
    expect(diagnostics.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))).toEqual([])
  }, 30_000)
})
