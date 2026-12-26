// From https://github.com/bloomrpc/bloomrpc-mock/blob/master/src/automock.ts
// TODO simplify this and rename to generate example payload
import { Enum, type Field, MapField, type Message, type Service, Type } from 'protobufjs';
import { v4 } from 'uuid';

interface MethodPayload {
  plain: {[key: string]: any};
  message: Message;
}

interface ServiceMethodsPayload {
  [name: string]: () => MethodPayload;
}

const enum MethodType {
  request,
  response
}

/**
 * Mock methods request
 */
export function mockRequestMethods(
  service: Service,
  mocks?: void | object,
) {
  return mockMethodReturnType(
    service,
    MethodType.request,
    mocks
  );
}

function mockMethodReturnType(
  service: Service,
  type: MethodType,
  mocks?: void | object,
): ServiceMethodsPayload {
  const serviceMethods = service.methods;

  return Object.keys(serviceMethods).reduce((methods: ServiceMethodsPayload, method: string) => {
    const serviceMethod = serviceMethods[method];

    const methodMessageType = type === MethodType.request
      ? serviceMethod.requestType
      : serviceMethod.responseType;

    // from the service outwards: another package may have a message of the same name
    const messageType = service.lookupType(methodMessageType);

    methods[method] = () => {
      let data = {};
      if (!mocks) {
        data = mockTypeFields(messageType, new StackDepth());
      }
      return { plain: data, message: messageType.fromObject(data) };
    };

    return methods;
  }, {});
}

/**
 * Mock a field type
 */
function mockTypeFields(type: Type, stackDepth: StackDepth): object {
  return stackDepth.within(`$type.${type.fullName}`, () => mockFields(type, stackDepth));
}

function mockFields(type: Type, stackDepth: StackDepth): object {
  const fieldsData: { [key: string]: any } = {};
  if (!type.fieldsArray) {
    return fieldsData;
  }
  return fieldsOf(type).reduce((data, field) => {
    const resolvedField = field.resolve();

    if (resolvedField.parent !== resolvedField.resolvedType) {
      if (resolvedField.repeated) {
        data[resolvedField.name] = [mockField(resolvedField, stackDepth)];
      } else {
        data[resolvedField.name] = mockField(resolvedField, stackDepth);
      }
    }

    return data;
  }, fieldsData);
}

// The fields to fill in: of a oneof (and every proto3 optional is one of its
// own), only the first, as a message holds one
const fieldsOf = (type: Type) => type.fieldsArray.filter(field => !field.partOf || field.partOf.fieldsArray[0] === field);

/**
 * Mock enum
 */
function mockEnum(enumType: Enum): number {
  const enumKey = Object.keys(enumType.values)[0];

  return enumType.values[enumKey];
}

// only a message can go round: many messages can each have a field of one name
const nests = (field: Field) => field instanceof MapField || isProtoType(field.resolvedType);

/**
 * Mock a field
 */
function mockField(field: Field, stackDepth: StackDepth): any {
  return nests(field) ? stackDepth.within(`$field.${field.name}`, () => mockFieldValue(field, stackDepth)) : mockFieldValue(field, stackDepth);
}

function mockFieldValue(field: Field, stackDepth: StackDepth): any {
  if (field instanceof MapField) {
    return mockMapField(field, stackDepth);
  }

  if (field.resolvedType instanceof Enum) {
    return mockEnum(field.resolvedType);
  }

  if (isProtoType(field.resolvedType)) {
    return mockTypeFields(field.resolvedType, stackDepth);
  }

  const mockPropertyValue = mockScalar(field.type, field.name);

  if (mockPropertyValue === null) {
    const resolvedField = field.resolve();

    return mockField(resolvedField, stackDepth);
  } else {
    return mockPropertyValue;
  }
}

function mockMapField(field: MapField, stackDepth: StackDepth): any {
  let mockPropertyValue = null;
  if (field.resolvedType === null) {
    mockPropertyValue = mockScalar(field.type, field.name);
  }

  if (mockPropertyValue === null) {
    const resolvedType = field.resolvedType;

    if (resolvedType instanceof Type) {
      mockPropertyValue = mockTypeFields(resolvedType, stackDepth);
    } else if (resolvedType instanceof Enum) {
      mockPropertyValue = mockEnum(resolvedType);
    } else if (resolvedType === null) {
      mockPropertyValue = {};
    }

  }

  return {
    [mockScalar(field.keyType, field.name)]: mockPropertyValue,
  };
}

function isProtoType(resolvedType: Enum | Type | null): resolvedType is Type {
  if (!resolvedType) {
    return false;
  }
  const fieldsArray: keyof Type = 'fieldsArray';
  return resolvedType instanceof Type || (
    fieldsArray in resolvedType && Array.isArray(resolvedType[fieldsArray])
  );
}

function mockScalar(type: string, fieldName: string): any {
  switch (type) {
    case 'string':
      return interpretMockViaFieldName(fieldName);
    case 'number':
      return 10;
    case 'bool':
      return true;
    case 'int32':
      return 10;
    case 'int64':
      return 20;
    case 'uint32':
      return 100;
    case 'uint64':
      return 100;
    case 'sint32':
      return 100;
    case 'sint64':
      return 1200;
    case 'fixed32':
      return 1400;
    case 'fixed64':
      return 1500;
    case 'sfixed32':
      return 1600;
    case 'sfixed64':
      return 1700;
    case 'double':
      return 1.4;
    case 'float':
      return 1.1;
    case 'bytes':
      return Buffer.from([0xa1, 0xb2, 0xc3]);
    default:
      return null;
  }
}

/**
 * Tries to guess a mock value from the field name.
 * Default Hello.
 */
function interpretMockViaFieldName(fieldName: string): string {
  const fieldNameLower = fieldName.toLowerCase();

  if (fieldNameLower.startsWith('id') || fieldNameLower.endsWith('id')) {
    return v4();
  }

  return 'Hello';
}

// Stops a type that goes round: once it has been filled in a few times, it isn't
// again inside itself. One used by many fields side by side always is, short
// of a message with more in it than a template is any use for.
const MAX_MESSAGES = 500;

class StackDepth {
  private readonly depths: Record<string, number> = {};
  private readonly path: string[] = [];
  private entered = 0;
  readonly maxStackSize: number;

  constructor(maxStackSize = 3) {
    this.maxStackSize = maxStackSize;
  }

  // what's made inside the type or field, or {} when there's been enough
  within<T extends object>(key: string, make: () => T): T | Record<string, never> {
    if ((this.path.includes(key) && this.depths[key] > this.maxStackSize) || this.entered >= MAX_MESSAGES) {
      return {};
    }
    this.depths[key] = (this.depths[key] || 0) + 1;
    this.entered++;
    this.path.push(key);
    try {
      return make();
    } finally {
      this.path.pop();
    }
  }
}

// Skeleton (empty/zero) request body for a gRPC method, derived from its
// request Message. Used to seed the body editor with field structure.
export function generateRequestTemplate(service: Service, methodName: string): object {
  const serviceMethod = service.methods[methodName];
  if (!serviceMethod) {
    throw new Error(`Method ${methodName} not found on service ${service.name}`);
  }
  const messageType = service.lookupType(serviceMethod.requestType);
  return templateTypeFields(messageType, new StackDepth());
}

function templateTypeFields(type: Type, stackDepth: StackDepth): object {
  return stackDepth.within(`$type.${type.fullName}`, () => templateFields(type, stackDepth));
}

function templateFields(type: Type, stackDepth: StackDepth): object {
  const fieldsData: { [key: string]: any } = {};
  if (!type.fieldsArray) {
    return fieldsData;
  }
  return fieldsOf(type).reduce((data, field) => {
    const resolvedField = field.resolve();
    if (resolvedField.repeated) {
      data[resolvedField.name] = [];
    } else if (resolvedField.parent === resolvedField.resolvedType) {
      data[resolvedField.name] = {}; // self-referential: surface field, skip recursion
    } else {
      data[resolvedField.name] = templateField(resolvedField, stackDepth);
    }
    return data;
  }, fieldsData);
}

function templateField(field: Field, stackDepth: StackDepth): any {
  return nests(field) ? stackDepth.within(`$field.${field.name}`, () => templateFieldValue(field, stackDepth)) : templateFieldValue(field, stackDepth);
}

function templateFieldValue(field: Field, stackDepth: StackDepth): any {
  if (field instanceof MapField) {
    return {};
  }
  if (field.resolvedType instanceof Enum) {
    return mockEnum(field.resolvedType);
  }
  if (isProtoType(field.resolvedType)) {
    return templateTypeFields(field.resolvedType, stackDepth);
  }
  return templateScalar(field.type);
}

function templateScalar(type: string): any {
  switch (type) {
    case 'string':
    case 'bytes':
      return '';
    case 'bool':
      return false;
    case 'double':
    case 'float':
    case 'int32':
    case 'int64':
    case 'uint32':
    case 'uint64':
    case 'sint32':
    case 'sint64':
    case 'fixed32':
    case 'fixed64':
    case 'sfixed32':
    case 'sfixed64':
    case 'number':
      return 0;
    default:
      return null; // message / unknown - caller recurses
  }
}
