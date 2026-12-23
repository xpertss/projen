import { Component, javascript } from 'projen';
import { DatabaseOptions } from './options';
import { StarterFile } from '../common/starter-file';

/**
 * DB provisioning construct + migration tooling wiring. The migration tool
 * itself is left fully pluggable per the spec's open question - if
 * `migrationTool` is provided it's added as a dev dependency and left for
 * the consuming team to wire up; no opinionated default is imposed.
 * The construct is a stub, written once.
 */
export class DatabaseComponent extends Component {
  constructor(project: javascript.NodeProject, options: DatabaseOptions = {}) {
    super(project, 'DatabaseComponent');

    const engine = options.engine ?? 'postgres';

    if (options.migrationTool) {
      project.addDevDeps(options.migrationTool);
    }

    const dynamodb = engine === 'dynamodb';
    const migrations = options.migrationTool ? ` and wire up migrations via ${options.migrationTool}` : '';
    new StarterFile(project, 'src/constructs/database.ts', [
      'import { Construct } from "constructs";',
      dynamodb
        ? 'import * as dynamodb from "aws-cdk-lib/aws-dynamodb";'
        : 'import * as rds from "aws-cdk-lib/aws-rds";',
      '',
      'export class Database extends Construct {',
      dynamodb
        ? '  public readonly table!: dynamodb.Table;'
        : '  public readonly instance!: rds.DatabaseInstance;',
      '',
      '  constructor(scope: Construct, id: string) {',
      '    super(scope, id);',
      `    // TODO: provision a ${engine} ${dynamodb ? 'table' : 'instance'}${migrations}`,
      '  }',
      '}',
    ]);
  }
}
