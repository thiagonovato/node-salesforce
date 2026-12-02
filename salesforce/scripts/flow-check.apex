// Verifies Lead_Consent_Guard and Lead_Speed_To_Lead, then rolls everything back.
// Run: sf apex run --file scripts/flow-check.apex --target-org terramark-dev
Savepoint sp = Database.setSavepoint();
try {
    Lead noConsent = new Lead(LastName = 'FlowCheckNo', Company = 'FlowCheck', TCPA_Consent__c = false);
    Lead withConsent = new Lead(LastName = 'FlowCheckYes', Company = 'FlowCheck', TCPA_Consent__c = true);
    insert new List<Lead>{ noConsent, withConsent };

    Map<Id, Lead> leads = new Map<Id, Lead>([SELECT Id, Do_Not_Call__c FROM Lead WHERE Id IN :new Set<Id>{ noConsent.Id, withConsent.Id }]);
    System.assertEquals(true, leads.get(noConsent.Id).Do_Not_Call__c, 'no consent => Do_Not_Call__c must be true');
    System.assertEquals(false, leads.get(withConsent.Id).Do_Not_Call__c, 'consent => Do_Not_Call__c untouched');

    List<Task> noConsentTasks = [SELECT Id FROM Task WHERE WhoId = :noConsent.Id];
    List<Task> consentTasks = [SELECT Subject, Priority, Status, OwnerId FROM Task WHERE WhoId = :withConsent.Id];
    System.assertEquals(0, noConsentTasks.size(), 'no consent => no speed-to-lead task');
    System.assertEquals(1, consentTasks.size(), 'consent => exactly one task');
    System.assertEquals('Call new lead within 5 minutes', consentTasks[0].Subject);
    System.assertEquals('High', consentTasks[0].Priority);
    System.assertEquals('Not Started', consentTasks[0].Status);
    System.debug('FLOW_CHECK_OK');
} finally {
    Database.rollback(sp);
}
