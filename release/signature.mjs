// Validate the public registry signature with the same code used by the agent.
import {readFileSync} from 'node:fs'
import {releaseFiles, signedIntegrity} from '../device-agent/dist/update-release.js'
import {AGENT_VERSION} from '../device-agent/dist/permissions.js'

const metadata = JSON.parse(readFileSync(0, 'utf8'))
const integrity = signedIntegrity(metadata, AGENT_VERSION)
const modules = releaseFiles(readFileSync(process.argv[2]), integrity, AGENT_VERSION)
if (modules.size !== 91) throw Error('Incorrect module count')
