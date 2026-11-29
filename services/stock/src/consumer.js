'use strict';

const { cache } = require('@erp/shared');

/**
 * Handles order events in the stock bounded context.
 *
 * Stock is already reserved by the ordenes transaction (one `salida` movement
 * inserted under the 005 trigger). This consumer must NOT insert another
 * movement: doing so would double-discount the order. It only invalidates the
 * productos cache so subsequent reads observe the reservation. The inbox
 * transaction in queue.js still makes redeliveries harmless.
 */
async function handleQueueEvent(message, _client) {
  if (message.event !== 'orden.creada') return { handled: false };

  const order = message.data || {};
  const fromItems = Array.isArray(order.items) && order.items.length > 0;
  const items = fromItems
    ? order.items
    : [{ producto_id: order.producto_id, cantidad: order.cantidad }];

  const productoIds = [];
  for (const item of items) {
    const productoId = Number(item.producto_id);
    const cantidad = Number(item.cantidad);
    if (
      !Number.isInteger(productoId) ||
      productoId <= 0 ||
      !Number.isInteger(cantidad) ||
      cantidad <= 0
    ) {
      throw new Error('orden.creada payload is invalid');
    }
    productoIds.push(productoId);
  }

  const uniqueIds = [...new Set(productoIds)];
  await Promise.all(uniqueIds.map(id => cache.del(`productos:id:${id}`)));
  await cache.del('productos:list:*');

  // Legacy single-product events keep the old return shape; multi-line events
  // report every invalidated product for logs/tests.
  if (fromItems) return { handled: true, productoIds: uniqueIds };
  return { handled: true, productoId: uniqueIds[0], cantidad: Number(items[0].cantidad) };
}

module.exports = { handleQueueEvent };
