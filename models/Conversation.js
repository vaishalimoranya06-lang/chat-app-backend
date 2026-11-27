const mongoosee = require('mongoose');

const conversationsSchema = new mongoosee.Schema({
    participants:[{type:mongoosee.Schema.Types.ObjectId, ref:'User'}],
    lastMessage:{type:mongoosee.Schema.Types.ObjectId, ref:'Message'},
    unreadCount:{type:Number,default:0}
},{timestamps:true});


const Conversation = mongoosee.model('Conversation',conversationsSchema);
module.exports = Conversation;